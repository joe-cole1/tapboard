import assert from "node:assert/strict";
import test from "node:test";

import { createBeverageService } from "../src/features/beverages/service.ts";
import { createFillService } from "../src/features/fills/service.ts";
import { createKegService } from "../src/features/kegs/service.ts";
import { readSystemActivityPageRows } from "../src/features/system/repository.ts";
import { createMachineKeyService } from "../src/features/machine-keys/service.ts";
import { createTapService } from "../src/features/taps/service.ts";
import { TelemetryService } from "../src/features/telemetry/service.ts";
import {
  openDatabase,
  type DatabaseConnection,
} from "../src/infrastructure/database/connection.ts";
import { adminApp } from "./fixtures/admin-app.ts";
import { defaultTheme } from "./fixtures/display-views.ts";
import { tapWars } from "./fixtures/events-views.ts";
import { systemPage } from "./fixtures/hardware-views.ts";
import { newTap, tapList, tapTab } from "./fixtures/tap-views.ts";

const SECRET = "SECRET_MYSTERY_BEER_NEVER_PUBLIC";

function seed(database: DatabaseConnection) {
  const beverages = createBeverageService(database);
  const kegs = createKegService(database);
  const fills = createFillService(database);
  const taps = createTapService(database);
  let kegNumber = 0;
  const fill = (name: string) => {
    const beverage = beverages.createCustomBeverage({ name });
    const keg = kegs.createKeg({ kegNumber: ++kegNumber, capacityMl: 19000 });
    return fills.createFill({ beverageId: beverage.beverage.id, kegId: keg.id });
  };
  return { taps, fill };
}

void test("Tap Wars previews a matchup before it starts, through the public projection only", async (context) => {
  const database = openDatabase(":memory:");
  const { taps, fill } = seed(database);
  const assign = (tapNumber: number, name: string) => {
    const tap = taps.createTap({ tapNumber });
    return { tap, assignment: taps.assignFill(tap.id, { fillId: fill(name).id }).assignment };
  };
  const mystery = assign(1, SECRET);
  const admin = await adminApp(context, database);
  const page = (query = "") => tapWars(admin, query);
  // tap-wars-mystery.spec.ts reads the note that stands here until two Taps can take part.
  const alone = await page();
  assert.deepEqual([alone.current, alone.eligible.length], [null, 1]);
  const open = assign(2, "Open Pale Ale");
  taps.updateAssignmentMystery(mystery.tap.id, {
    ...taps.getAssignmentMystery(mystery.tap.id),
    enabled: true,
  });

  // Nothing chosen: guests see nothing, and Start waits for a pair.
  const empty = await page();
  assert.equal(empty.publicVisible, null);
  assert.deepEqual(empty.matchup, { side1: "", side2: "", banner: null });

  // A chosen pair opens with the real banner at 0 votes. The Mystery side shows only its public
  // title, so the hidden beverage name appears nowhere on the page.
  const pair = `?side1=${mystery.assignment.id}&side2=${open.assignment.id}`;
  const previewed = await page(pair);
  const { banner } = previewed.matchup;
  assert.equal(banner?.status, "active");
  assert.equal(banner.side1.title, "Mystery Tap");
  assert.equal(banner.side2.title, "Open Pale Ale");
  assert.equal(banner.statusLabel, "No votes yet");
  assert.equal(banner.totalVotes, 0);
  assert.doesNotMatch(JSON.stringify(previewed), new RegExp(SECRET, "u"));
  // The pair travels to the Start form.
  assert.equal(previewed.matchup.side1, mystery.assignment.id);
  assert.equal(previewed.matchup.side2, open.assignment.id);

  // The same Tap twice, or an assignment that isn't eligible, previews nothing.
  const duplicate = await page(`?side1=${open.assignment.id}&side2=${open.assignment.id}`);
  assert.deepEqual(duplicate.matchup, {
    side1: open.assignment.id,
    side2: open.assignment.id,
    banner: null,
  });
  const unknown = await page(`?side1=${open.assignment.id}&side2=not-an-assignment`);
  assert.deepEqual(unknown.matchup, { side1: open.assignment.id, side2: "", banner: null });

  // A Tap that loses its keg leaves the choice.
  taps.unassign(open.tap.id);
  const gone = await page(pair);
  assert.deepEqual(gone.matchup, { side1: mystery.assignment.id, side2: "", banner: null });
  assert.deepEqual(
    gone.eligible.map(({ tapNumber }) => tapNumber),
    [1],
  );
});

void test("the Tap's History tab lists its Fills and only its own Activity, and forms return to their tab", async (context) => {
  const database = openDatabase(":memory:");
  const { taps, fill } = seed(database);
  const tap = taps.createTap({ tapNumber: 3 });
  const other = taps.createTap({ tapNumber: 4 });
  taps.assignFill(tap.id, { fillId: fill("First Saison").id });
  taps.unassign(tap.id);
  taps.assignFill(tap.id, { fillId: fill("Second Stout").id });
  taps.assignFill(other.id, { fillId: fill("Other Tap Lager").id });
  const admin = await adminApp(context, database);

  const { history } = (await tapTab(admin, tap.id, "history")).tap;
  // Newest first: the Fill on tap now, then the one taken off. Another Tap's Fill is not listed.
  assert.deepEqual(
    history.fills.map(({ beverageName, endLabel }) => [beverageName, endLabel]),
    [
      ["Second Stout", "On tap now"],
      ["First Saison", "Taken off tap"],
    ],
  );

  // Activity is filtered to this Tap's own entries.
  const own = readSystemActivityPageRows(database, { tapId: tap.id });
  assert.ok(own.length > 0);
  assert.ok(own.every((item) => item.entityType === "tap" && item.entityId === tap.id));
  assert.equal(history.activity?.items.length, own.length);

  // Each form returns to the tab it lives on.
  assert.match(
    await admin.post(`/admin/taps/${tap.id}/maintenance`, { maintenanceType: "line_cleaned" }),
    new RegExp(`^/admin/taps/${tap.id}/maintenance\\?notice=`, "u"),
  );
  assert.match(
    await admin.post(`/admin/taps/${tap.id}/authority`, {
      levelSourceId: "",
      conditionSourceId: "",
      flowSourceId: "",
    }),
    new RegExp(`^/admin/taps/${tap.id}/sensors\\?`, "u"),
  );
  assert.match(
    await admin.post(`/admin/taps/${tap.id}/display`, { showAbv: "hide" }),
    new RegExp(`^/admin/taps/${tap.id}\\?notice=`, "u"),
  );
  const { maintenance } = (await tapTab(admin, tap.id, "maintenance")).tap;
  assert.deepEqual(
    maintenance.records.map(({ typeLabel }) => typeLabel),
    ["Line cleaned"],
  );
});

void test("a Tap's card shows its own choice or the Display default, and a switch changes only its own number", async (context) => {
  const database = openDatabase(":memory:");
  const { taps, fill } = seed(database);
  const tap = taps.createTap({ tapNumber: 1 });
  taps.assignFill(tap.id, { fillId: fill("Live Lager").id });
  const admin = await adminApp(context, database);
  const save = async (values: Record<string, string>) => {
    const { status, body } = await admin.act(`/admin/taps/${tap.id}/display`, values);
    assert.deepEqual([status, body.path], [200, `/admin/taps/${tap.id}`]);
    assert.ok(body.notice);
  };
  const card = async () =>
    Object.fromEntries(
      (await tapTab(admin, tap.id, "card")).tap.cardMetrics.map(({ label, shown, overridden }) => [
        label,
        `${shown ? "shown" : "hidden"}${overridden ? " here" : ""}`,
      ]),
    );
  // The Display default: everything but SRM.
  const defaults = { ABV: "shown", IBU: "shown", OG: "shown", FG: "shown", SRM: "hidden" };
  const first = await admin.act("/admin/display/tap-card", {
    updatedAt: String((await defaultTheme(admin)).tapCards.revision),
    showAbv: "true",
    showIbu: "true",
    showOg: "true",
    showFg: "true",
    remainingMode: "percent",
  });
  assert.equal(first.status, 200);
  assert.deepEqual(await card(), defaults);

  await save({
    showAbv: "inherit",
    showIbu: "show",
    showOg: "hide",
    showFg: "inherit",
    showSrm: "hide",
  });
  const own = { ...defaults, IBU: "shown here", OG: "hidden here", SRM: "hidden here" };
  assert.deepEqual(await card(), own);
  await save({ showOg: "show" });
  assert.deepEqual(await card(), { ...own, OG: "shown here" });
  await save({ showIbu: "inherit" });
  assert.deepEqual(await card(), { ...own, OG: "shown here", IBU: "shown" });

  // A new default reaches only the numbers without a choice of their own.
  const changed = await admin.act("/admin/display/tap-card", {
    updatedAt: String(first.body.revision),
    showAbv: "true",
    showFg: "true",
    remainingMode: "pours",
  });
  assert.deepEqual([changed.status, changed.body.path], [200, "/admin/display/shared"]);
  assert.deepEqual((await defaultTheme(admin)).tapCards, {
    revision: changed.body.revision,
    showAbv: true,
    showIbu: false,
    showOg: false,
    showFg: true,
    showSrm: false,
    remainingMode: "pours",
  });
  const now = { ABV: "shown", IBU: "hidden", OG: "hidden", FG: "shown", SRM: "hidden" };
  assert.deepEqual(await card(), { ...now, OG: "shown here", SRM: "hidden here" });
  const all = ["showAbv", "showIbu", "showOg", "showFg", "showSrm"];
  await save(Object.fromEntries(all.map((field) => [field, "inherit"])));
  assert.deepEqual(await card(), now);
  const listed = (await tapList(admin)).taps.find(({ id }) => id === tap.id);
  assert.ok(listed?.vessel);
});

void test("each Tap tab holds only its own data, with every choice of sensor", async (context) => {
  context.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-08-01T00:00:00.000Z") });
  const database = openDatabase(":memory:");
  const { taps, fill } = seed(database);
  const tap = taps.createTap({
    tapNumber: 3,
    name: "Porch",
    gasType: "CO2 & <tag>",
    servingPressureKpa: 82.5,
  });
  const telemetry = new TelemetryService({
    database,
    machineKeyService: createMachineKeyService(database),
  });
  const scale = telemetry.createSource({ name: "Scale" });
  const gone = telemetry.createSource({ name: "Old scale" }).source;
  telemetry.disableSource(gone.id);
  const inputs = { level: [scale.source.id], condition: [], flow: [] };
  telemetry.setTapInputs(tap.id, { ...inputs, condition: [scale.source.id] });
  const onTap = fill("Porch Porter");
  fill("Available Ale");
  createFillService(database).markOnDeck(fill("Queued Pilsner").id);
  const admin = await adminApp(context, database);
  const revision = taps.getTap(tap.id).updatedAt;

  const title = "Tap 3 — Porch";
  const tabs = [
    ["card", "Public card", "cardMetrics"],
    ["identity", "Identity", "configuration"],
    ["sensors", "Sensors", "detector"],
    ["maintenance", "Maintenance", "maintenance"],
    ["history", "History", "history"],
  ] as const;
  for (const [tab, , data] of tabs) {
    const view = await tapTab(admin, tap.id, tab);
    assert.deepEqual([view.tab, view.header.title], [tab, title]);
    assert.deepEqual(
      view.tabs.items,
      tabs.map(([each, name]) => ({
        label: name,
        href: `/admin/taps/${tap.id}${each === "card" ? "" : `/${each}`}`,
        current: each === tab,
      })),
    );
    for (const [, , other] of tabs)
      assert.equal(other in view.tap, other === data, `${tab} and ${other}`);
  }

  const { tap: identity } = await tapTab(admin, tap.id, "identity");
  assert.deepEqual(
    [identity.identity.updatedAt, identity.identity.updatedAtLabel],
    [revision, "Aug 1, 2026, 12:00 AM UTC"],
  );
  assert.equal(identity.lifecycle.firstUsedAtLabel, "Never");
  assert.equal(identity.identity.confirmationLabel, title);
  assert.equal(identity.configuration.gasType, "CO2 & <tag>", "text stays text");
  const fills = identity.assignableFills.map(({ label }) => label).join("\n");
  for (const name of ["Available Ale", "Queued Pilsner"]) assert.ok(fills.includes(name), name);

  const sent = await admin.request("POST", "/api/v1/telemetry/taps/3", {
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${scale.initialToken}`,
    },
    body: JSON.stringify({
      client_sample_id: "one",
      measured_at: "2026-08-01T00:00:00.000Z",
      readings: [{ metric: "pressure", value: 82.737088, unit: "kpa" }],
    }),
  });
  assert.equal(sent.status, 200, sent.body);
  const sensors = await tapTab(admin, tap.id, "sensors");
  assert.deepEqual(sensors.breadcrumbParents?.at(-1), {
    label: title,
    href: `/admin/taps/${tap.id}`,
  });
  const shown = sensors.tap.telemetry;
  assert.equal(shown.authoritySummary, "Level and condition: Scale · Flow: none");
  assert.match(shown.pressureLabel, /^12\.0 psi, measured Aug 1, 2026, 12:00 AM UTC/u);
  // Every choice of every job offers the sensor in use, and none offers the removed one (#225).
  assert.deepEqual(
    shown.jobs.map(({ choices }) => choices.map(({ name }) => name)),
    ["level", "condition", "flow"].map((job) =>
      ["", "2", "3"].map((choice) => `${job}SourceId${choice}`),
    ),
  );
  for (const { options } of shown.jobs) {
    const offered = options.map(({ id }) => id);
    assert.ok(offered.includes(scale.source.id) && !offered.includes(gone.id));
  }
  const { groups } = sensors.tap.detector;
  assert.ok(groups.some((group) => group.title === "When a pour starts"));
  assert.ok(sensors.tap.health.sections.some((section) => section.title === "Low keg level"));

  const units = await admin.act("/admin/system/units", {
    updatedAt: String((await systemPage(admin)).units.revision),
    unitSystem: "metric",
  });
  assert.equal(units.status, 200);
  const metric = (await tapTab(admin, tap.id, "sensors")).tap;
  assert.match(metric.telemetry.pressureLabel, /^82\.7 kPa, measured Aug 1, 2026/u);
  const drop = metric.detector.groups
    .flatMap(({ fields }) => fields)
    .find(({ label }) => label === "Smallest drop (mL)");
  assert.equal(drop?.placeholder, "Automatic: 23.66 mL");
  const { configuration } = (await tapTab(admin, tap.id, "identity")).tap;
  assert.equal(configuration.units.pressure, "kPa");

  // The Filled Keg on tap, and its link, are on the Identity tab.
  context.mock.timers.tick(60_000);
  taps.assignFill(tap.id, { fillId: onTap.id });
  const { assignment } = (await tapTab(admin, tap.id, "identity")).tap;
  assert.equal(assignment.active?.assignedAtLabel, "Aug 1, 2026, 12:01 AM UTC");
  assert.equal(assignment.active.kegId, onTap.kegId);
  assert.deepEqual(
    assignment.actions.map(({ href }) => href),
    [`/admin/keg-room/fills/${onTap.id}`],
  );

  const listed = (await tapList(admin)).taps.find(({ id }) => id === tap.id);
  assert.deepEqual([listed?.tapNumber, listed?.name], [3, "Porch"]);
  assert.equal("gasType" in listed!, false);
  assert.deepEqual(Object.keys(await newTap(admin)).sort(), ["suggestedNumber", "units"]);
});

void test("a Tap is added, set up, given a keg and sensors, and deleted only by its exact name", async (context) => {
  const database = openDatabase(":memory:");
  const { taps, fill } = seed(database);
  const admin = await adminApp(context, database);
  const made = await admin.act("/admin/taps/create", {
    units: "metric",
    tapNumber: "4",
    name: "Porch",
    enabled: "true",
    gasType: "CO2",
    servingPressureKpa: "80",
    lineLengthMm: "1.6",
    lineDiameterMm: "4",
    notes: "Created notes",
  });
  assert.equal(made.status, 200);
  const { id } = taps.listTaps()[0]!;
  const stored = () => {
    const { tapNumber, name, enabled, gasType, notes, ...tap } = taps.getTap(id);
    const line = [tap.servingPressureKpa, tap.lineLengthMm, tap.lineDiameterMm];
    return [tapNumber, name, enabled, gasType, ...line, notes];
  };
  assert.deepEqual(stored(), [4, "Porch", true, "CO2", 80, 1600, 4, "Created notes"]);

  /** A form of the Tap page. `updatedAt` is the Tap's revision. */
  const send = async (action: string, values: Record<string, string>, tab: string) => {
    const { status, body } = await admin.act(`/admin/taps/${id}/${action}`, values);
    assert.deepEqual([status, body.path], [200, `/admin/taps/${id}/${tab}`], action);
    assert.ok(body.notice);
    return body.notice;
  };
  await send("update", { name: "Patio" }, "identity");
  assert.deepEqual(stored(), [4, "Patio", true, "CO2", 80, 1600, 4, "Created notes"]);
  // The name has a form of its own, so the details leave it alone.
  const details = {
    units: "metric",
    tapNumber: "4",
    enabled: "true",
    gasType: "Nitrogen",
    servingPressureKpa: "83.5",
    lineLengthMm: "2",
    lineDiameterMm: "5",
    notes: "Updated notes",
  };
  await send("update", details, "identity");
  assert.deepEqual(stored(), [4, "Patio", true, "Nitrogen", 83.5, 2000, 5, "Updated notes"]);

  // Each job gets its own sensor. Only another level or flow sensor needs a new starting level.
  const telemetry = new TelemetryService({
    database,
    machineKeyService: createMachineKeyService(database),
  });
  const [scale, probe] = ["Scale", "Probe"].map((name) => telemetry.createSource({ name }).source);
  telemetry.setTapInputs(id, { level: [scale!.id], condition: [], flow: [] });
  const jobs = { levelSourceId: scale!.id, conditionSourceId: probe!.id, flowSourceId: "" };
  assert.equal(await send("authority", jobs, "sensors"), "Sources saved.");
  const chosen = () => {
    const { level, condition, flow } = telemetry.getTapInputs(id);
    return [level, condition, flow].map((inputs) => inputs.map(({ sourceId }) => sourceId));
  };
  assert.deepEqual(chosen(), [[scale!.id], [probe!.id], []]);
  assert.equal(
    await send(
      "authority",
      { levelSourceId: "", conditionSourceId: "", flowSourceId: "" },
      "sensors",
    ),
    "Sources saved. The next steady reading sets the new level.",
  );
  assert.deepEqual(chosen(), [[], [], []]);

  const kegFill = fill("Patio Pils");
  await send("assign", { fillId: kegFill.id }, "identity");
  assert.equal(taps.getTap(id).activeAssignment?.fillId, kegFill.id);
  assert.equal(taps.getAssignmentMystery(id).enabled, false);
  taps.unassign(id);

  const unused = taps.createTap({ tapNumber: 5, name: "Spare" });
  const path = `/admin/taps/${unused.id}/delete`;
  for (const confirmation of [{}, { confirmation: "Tap 5" }, { confirmation: "tap 5 — spare" }]) {
    assert.ok((await admin.refused(path, confirmation)).status < 500);
    assert.equal(taps.getTap(unused.id).name, "Spare");
  }
  const deleted = await admin.act(path, { confirmation: "Tap 5 — Spare", reason: "Never used" });
  assert.equal(deleted.status, 200);
  assert.ok(deleted.body.notice);
  assert.throws(() => taps.getTap(unused.id));
  const audit = database.prepare<[], { reason: string }>("SELECT reason FROM deletion_audit").all();
  assert.deepEqual(audit, [{ reason: "Never used" }]);
});

void test("every Tap setting saves live as JSON, keeping the Tap's revision current", async (context) => {
  const database = openDatabase(":memory:");
  const { taps, fill } = seed(database);
  const tap = taps.createTap({ tapNumber: 7 });
  taps.assignFill(tap.id, { fillId: fill("Live Lager").id });
  const admin = await adminApp(context, database);
  const revision = () => taps.getTap(tap.id).updatedAt;
  const path = (action: string) => `/admin/taps/${tap.id}/${action}`;

  // A metric switch sends one field and leaves the others; the answer has the new revision.
  const metric = await admin.act(path("display"), { updatedAt: revision(), showAbv: "hide" });
  assert.equal(metric.status, 200);
  const { cardMetrics } = (await tapTab(admin, tap.id, "card")).tap;
  assert.deepEqual(
    cardMetrics.map(({ field, shown, overridden }) => [field, overridden ? shown : "inherit"]),
    [
      ["showAbv", false],
      ["showIbu", "inherit"],
      ["showOg", "inherit"],
      ["showFg", "inherit"],
      ["showSrm", "inherit"],
    ],
  );
  assert.equal(metric.body.revision, revision());
  // A stale revision is a conflict, never a silent overwrite.
  const stale = await admin.refused(path("display"), {
    updatedAt: "2000-01-01T00:00:00.000Z",
    showAbv: "show",
  });
  assert.equal(stale.status, 409);

  // Mystery Tap saves its whole form.
  const mystery = await admin.act(path("mystery"), {
    updatedAt: revision(),
    enabled: "true",
    revealStyle: "true",
    revealAbv: "false",
  });
  assert.equal(mystery.status, 200);
  assert.equal(mystery.body.revision, revision());
  const saved = taps.getAssignmentMystery(tap.id);
  assert.equal(saved.enabled, true);
  assert.equal(saved.revealStyle, true);
  assert.equal(saved.revealAbv, false);

  // Tap details: a new number needs the acknowledgement.
  const details = {
    units: "metric",
    tapNumber: "8",
    enabled: "true",
    gasType: "CO2",
    servingPressureKpa: "",
    lineLengthMm: "",
    lineDiameterMm: "",
    notes: "",
  };
  const blocked = await admin.refused(path("update"), {
    updatedAt: revision(),
    ...details,
    acknowledgeTelemetryEndpointImpact: "false",
  });
  assert.equal(blocked.status, 400);
  assert.ok(Object.hasOwn(blocked.fields ?? {}, "acknowledgeTelemetryEndpointImpact"));
  assert.equal(taps.getTap(tap.id).tapNumber, 7);
  const renumbered = await admin.act(path("update"), {
    updatedAt: revision(),
    ...details,
    acknowledgeTelemetryEndpointImpact: "true",
  });
  assert.equal(renumbered.status, 200);
  assert.equal(taps.getTap(tap.id).tapNumber, 8);
  assert.equal(taps.getTap(tap.id).gasType, "CO2");
  // The name still saves on its own, with its revision check.
  const named = await admin.act(path("update"), { updatedAt: revision(), name: "Live Tap" });
  assert.equal(named.status, 200);
  assert.equal(taps.getTap(tap.id).name, "Live Tap");

  // Sensors and the overrides answer with their own message or "Saved."
  const sources = await admin.act(path("authority"), {
    updatedAt: revision(),
    levelSourceId: "",
    conditionSourceId: "",
    flowSourceId: "",
  });
  assert.equal(sources.status, 200);
  assert.equal(sources.body.notice, "Sources saved.");
  const sensor = new TelemetryService({
    database,
    machineKeyService: createMachineKeyService(database),
  }).createSource({ name: "Scale" }).source.id;
  const twice = await admin.refused(path("authority"), {
    updatedAt: revision(),
    levelSourceId: sensor,
    levelSourceId2: sensor,
    conditionSourceId: "",
    flowSourceId: "",
  });
  assert.equal(twice.status, 400);
  assert.deepEqual(twice.fields, {
    levelSourceId2: "Choose a sensor only once for each job.",
  });
  for (const action of ["detector-config", "health-config"]) {
    const cleared = await admin.act(path(action), {
      units: "metric",
      updatedAt: revision(),
    });
    assert.equal(cleared.status, 200, action);
    assert.equal(cleared.body.notice, "Saved", action);
  }
});
