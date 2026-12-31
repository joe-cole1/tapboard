import { EQUIPMENT_CHECK_IDS } from "../../health/types.ts";
import type { SystemActivityFacts, SystemActivityItem } from "../../system/types.ts";
import { healthCheckPresentation } from "./detector-presentation.ts";
import { pourVolume } from "./presentation.ts";

type Entry = Pick<SystemActivityItem, "action" | "actorType" | "entityType"> & {
  readonly facts: SystemActivityFacts;
};

/** Shown for an entry this version does not know, such as one written by a newer version. */
export const UNKNOWN_ACTIVITY = "Something changed that this version cannot describe";

const LINE_MAINTENANCE: Readonly<Record<string, string>> = {
  line_cleaned: "line cleaned",
  sanitized: "line sanitized",
  inspection: "inspected",
  repair: "repaired",
};

const SOURCE_ROLES: Readonly<Record<string, string>> = {
  level: "level source",
  condition: "temperature and pressure source",
  flow: "flow source",
};

const DESTINATION_CHANGES: Readonly<Record<string, string>> = {
  created: "added",
  required: "Required setting changed",
  retired: "removed",
  token_configured: "access token saved",
  token_removed: "access token removed",
  header_secret_configured: "secret header saved",
  header_secret_removed: "secret header removed",
  metadata: "renamed",
  versioned: "settings changed",
  enabled: "turned on",
  disabled: "turned off",
};

const TAP_WAR_TRANSITIONS: Readonly<Record<string, string>> = {
  started: "Tap War started",
  paused: "Tap War paused",
  resumed: "Tap War resumed",
  stopped: "Tap War finished",
  dismissed: "Tap War results hidden",
};

const onOff = (on: boolean | null): string => (on === true ? "turned on" : "turned off");
const plural = (count: number, one: string, many = `${one}s`): string =>
  `${count} ${count === 1 ? one : many}`;

function tapName({ tapNumber }: SystemActivityFacts): string {
  return tapNumber === null ? "a deleted Tap" : `Tap ${tapNumber}`;
}
function kegName({ kegNumber }: SystemActivityFacts): string {
  return kegNumber === null ? "a deleted Keg" : `Keg ${kegNumber}`;
}
function fillName({ beverageName, kegNumber }: SystemActivityFacts): string {
  if (beverageName === null && kegNumber === null) return "a deleted Filled Keg";
  if (kegNumber === null) return beverageName!;
  return beverageName === null ? `Keg ${kegNumber}` : `${beverageName} (Keg ${kegNumber})`;
}

function tapSentence(entry: Entry): string | null {
  const { facts } = entry;
  const tap = tapName(facts);
  if (entry.action === "deletion") return `${tap} deleted`;
  if (facts.role !== null) {
    const role = SOURCE_ROLES[facts.role];
    if (role === undefined) return null;
    const job = role.replace(/ source$/u, "");
    const used = facts.name ?? "a deleted source";
    if (facts.change === "went_silent")
      return `${tap} ${job} switched to ${used}, because ${facts.previousName ?? "a deleted source"} went quiet`;
    if (facts.change === "came_back") return `${tap} went back to ${used} for its ${job}`;
    if (facts.change === "choices_changed") return `${tap} ${job} choices changed`;
    if (facts.active !== true) return `${tap} ${role} removed`;
    return `${tap} ${role} set to ${facts.name ?? "a deleted source"}`;
  }
  switch (facts.transition ?? facts.change) {
    case "created":
      return `${tap} added`;
    case "updated":
      return `${tap} details changed`;
    case "name_autosaved":
      return `${tap} name changed`;
    case "mystery_updated":
      return `${tap} mystery ${onOff(facts.enabled)}`;
    case "assigned":
      return `${fillName(facts)} put on ${tap}`;
    case "unassigned":
      return `${fillName(facts)} taken off ${tap}`;
    case "moved":
      return `${fillName(facts)} moved from ${tap} to ${facts.targetTapNumber === null ? "a deleted Tap" : `Tap ${facts.targetTapNumber}`}`;
    case "retired":
      return `${tap} retired`;
    case "display_order_changed":
      return "Tap order on displays changed";
    default:
      return null;
  }
}

function fillSentence(entry: Entry): string | null {
  const { facts } = entry;
  const fill = fillName(facts);
  if (entry.action === "deletion") return `${fill} deleted`;
  if (facts.featured !== null)
    return facts.featured ? `${fill} featured` : `${fill} no longer featured`;
  switch (facts.transition ?? facts.change) {
    case "created":
      return `${kegName(facts)} filled with ${facts.beverageName ?? "a deleted beverage"}`;
    case "on_deck_reordered":
      return "On Deck order changed";
    case "mystery_updated":
      return `${fill} mystery ${onOff(facts.enabled)}`;
    case "marked_on_deck":
      return `${fill} put On Deck`;
    case "removed_from_on_deck":
      return `${fill} taken off On Deck`;
    case "kicked":
      return `${fill} kicked`;
    case "ratings_cleared":
      return `${fill} guest ratings cleared`;
    default:
      return null;
  }
}

function kegSentence(entry: Entry): string | null {
  const { facts } = entry;
  const keg = kegName(facts);
  if (entry.action === "deletion") return `${keg} deleted`;
  if (entry.action === "transition")
    return facts.active === null
      ? null
      : `${keg} ${facts.active ? "back in use" : "taken out of use"}`;
  switch (facts.change) {
    case "created":
      return `${keg} added`;
    case "updated":
      return `${keg} details changed`;
    case "label_autosaved":
      return `${keg} label changed`;
    case "maintenance_recorded":
      return `${keg} maintenance recorded`;
    default:
      return null;
  }
}

function beverageSentence(entry: Entry): string | null {
  const { facts } = entry;
  const beverage = facts.beverageName ?? "a deleted beverage";
  if (entry.action === "deletion") return `${beverage} deleted`;
  switch (facts.transition ?? facts.change) {
    case "created":
      return `${beverage} added`;
    case "updated":
      return `${beverage} details changed`;
    case "sensory_overrides_updated":
      return `${beverage} taste scores changed`;
    case "brewing_updated":
      return `${beverage} brewing settings changed`;
    case "linked":
      return `${beverage} added from Brewfather`;
    case "overrides_updated":
      return `${beverage} display details changed`;
    case "recipe_imported":
      return `${beverage} recipe imported`;
    case "unlinked":
      return `${beverage} unlinked from Brewfather`;
    default:
      return null;
  }
}

function brewfatherSentence({ change, enabled, failed, synced }: SystemActivityFacts) {
  switch (change) {
    case "configured":
      return "Brewfather account saved";
    case "sync_enabled_changed":
      return `Brewfather sync ${onOff(enabled)}`;
    case "discovery_statuses_changed":
      return "Brewfather batch statuses changed";
    case "synced":
      return failed === true
        ? "Brewfather refresh had problems"
        : `Brewfather refreshed ${plural(synced ?? 0, "beverage")}`;
    default:
      return null;
  }
}

function sourceSentence(entry: Entry): string | null {
  const source = entry.facts.name ?? "a deleted scale or sensor";
  switch (entry.action) {
    case "api_key_created":
      return `${source} added as a scale or sensor`;
    case "api_key_rotated":
      return `${source} key replaced`;
    case "api_key_revoked":
      return `${source} removed`;
    case "entity_changed":
      return entry.facts.change === "mapping_changed"
        ? `${source} mapping changed`
        : `Scale or sensor renamed to ${source}`;
    default:
      return null;
  }
}

function readKeySentence({ action, facts }: Entry): string | null {
  const key = facts.name ?? "A deleted key";
  switch (action) {
    case "api_key_created":
      return `${key} added as a key`;
    case "api_key_rotated":
      return `${key} key replaced`;
    case "api_key_revoked":
      return `${key} removed`;
    case "entity_changed":
      return `${key} settings changed`;
    default:
      return null;
  }
}

function healthSentence({ facts }: Entry): string | null {
  if (facts.checkId === null) return null;
  const equipment = (EQUIPMENT_CHECK_IDS as readonly string[]).includes(facts.checkId);
  const about = equipment ? (facts.name ?? "Removed Equipment") : tapName(facts);
  const check = `${about}: ${healthCheckPresentation(facts.checkId).title.toLowerCase()}`;
  switch (facts.transition) {
    case "opened":
      return `${check} ${facts.severity === "critical" ? "critical alert" : "warning"} started`;
    case "severity_changed":
      return facts.severity === "critical"
        ? `${check} warning became critical`
        : `${check} alert dropped to a warning`;
    case "acknowledged":
      return `${check} warning acknowledged`;
    case "cooldown_changed":
      return `${check} reminder pause changed`;
    case "resolved":
      return `${check} warning cleared`;
    default:
      return null;
  }
}

const EQUIPMENT_CHANGES: Readonly<Record<string, string>> = {
  created: "added",
  updated: "name or kind changed",
  limits_changed: "limits changed",
  deleted: "removed",
};

function equipmentSentence({ facts }: Entry): string | null {
  const change = facts.change === null ? undefined : EQUIPMENT_CHANGES[facts.change];
  return change === undefined ? null : `${facts.name ?? "Removed Equipment"} ${change}`;
}

function outboundSentence({ action, facts }: Entry): string | null {
  const destination = facts.name ?? "a deleted connection";
  if (action === "status_degraded") return `Deliveries to ${destination} are failing`;
  if (action === "status_recovered") return `Deliveries to ${destination} are working again`;
  const change = facts.change === null ? undefined : DESTINATION_CHANGES[facts.change];
  return change === undefined ? null : `${destination} ${change}`;
}

function recordSentence(entry: Entry, unitSystem: string): string | null {
  const { facts } = entry;
  switch (entry.entityType) {
    case "tasting":
      return (
        "Tasting " +
        (entry.action === "deletion" ? "deleted" : facts.change === "saved" ? "saved" : "changed") +
        (facts.beverageName ? " for " + facts.beverageName : "")
      );
    case "tap":
      return tapSentence(entry);
    case "fill":
      return fillSentence(entry);
    case "keg":
      return kegSentence(entry);
    case "beverage":
      return beverageSentence(entry);
    case "brewfather_account":
      return brewfatherSentence(facts);
    case "telemetry_source":
      return sourceSentence(entry);
    case "read_client":
      return readKeySentence(entry);
    case "outbound_destination":
      return outboundSentence(entry);
    case "equipment":
      return equipmentSentence(entry);
    case "health_incident":
      return healthSentence(entry);
    case "pour":
      return `${facts.volumeMl === null ? "A pour" : pourVolume(facts.volumeMl, unitSystem)} of ${facts.beverageName ?? "a deleted beverage"} poured from ${tapName(facts)}`;
    case "telemetry_epoch":
      return facts.transition === "manual_rebaseline"
        ? `${tapName(facts)} keg level reset`
        : facts.transition === "implausible_jump_warning"
          ? `${tapName(facts)} level changed too much to be a pour`
          : facts.transition === "level_paused"
            ? `${tapName(facts)} scale check started`
            : facts.transition === "level_resumed"
              ? `${tapName(facts)} scale check finished`
              : null;
    case "tap_line_maintenance":
      return `${tapName(facts)} ${LINE_MAINTENANCE[facts.maintenanceType ?? ""] ?? "maintenance recorded"}`;
    case "tap_war":
      return facts.transition === null ? null : (TAP_WAR_TRANSITIONS[facts.transition] ?? null);
    case "health_tap_override":
      return `${tapName(facts)} health rules ${facts.cleared === true ? "set back to the defaults" : "changed"}`;
    case "tap_detector_override":
      return `${tapName(facts)} pour detection settings changed`;
    case "tap_card_display_override":
      return `${tapName(facts)} card settings changed`;
    case "beverage_pour_settings": {
      const beverage = facts.beverageName ?? "a deleted beverage";
      return facts.volumeMl === null
        ? `${beverage} pour size set back to the default`
        : `${beverage} pour size set to ${pourVolume(facts.volumeMl, unitSystem)}`;
    }
    case "forecast_settings":
      return facts.volumeMl === null
        ? "Default serving size changed"
        : `Default serving size set to ${pourVolume(facts.volumeMl, unitSystem)}`;
    case "admin_session":
      return "An Admin session was signed out";
    case "auth_session_settings":
      return "Sign-in time limits changed";
    case "beverage_settings":
      return "Beverage settings changed";
    case "fill_settings":
      return "Beverage cleanup setting changed";
    case "detector_global_config":
      return "Pour detection defaults changed";
    case "detector_arbitration_group":
      return `Neighboring Taps group changed${facts.name === null ? "" : `: ${facts.name}`}`;
    case "display_settings":
      return "Display settings changed";
    case "bottom_line_settings":
      return "Bottom line settings changed";
    case "tap_card_display_settings":
      return "Tap card settings changed";
    case "health_global_config":
      return "Default health rules changed";
    case "system_retention_settings":
      return "Record keeping times changed";
    case "telemetry_settings":
      return "Telemetry settings changed";
    case "machine_api_key":
    case "secret":
    case null:
      return actionSentence(entry);
  }
}

/** Entries that name no record, or only a credential. */
function actionSentence({ action, actorType, facts }: Entry): string | null {
  switch (action) {
    case "auth_login_succeeded":
      return "Signed in to Admin";
    case "auth_login_failed":
      return "Wrong Admin PIN entered";
    case "auth_throttled":
      return "Sign-in blocked after too many wrong PINs";
    case "credential_changed":
      return "Admin PIN changed";
    case "operator_pin_reset":
      return "Admin PIN reset from the command line";
    case "session_revoked":
      return actorType === "system" ? "Signed out of Admin" : "An Admin session was signed out";
    case "sessions_revoked":
      return `${plural(facts.count ?? 0, "Admin session")} signed out`;
    case "api_key_created":
      return "Device key created";
    case "api_key_rotated":
      return "Device key replaced";
    case "api_key_revoked":
      return "Device key turned off";
    case "secret_configured":
      return "A password or token was saved";
    case "secret_removed":
      return "A password or token was removed";
    case "secret_rotation_completed":
      return "Saved passwords and tokens encrypted with the new key";
    case "capacity_degraded":
      return "Delivery queue is full, so new events are not queued";
    case "capacity_recovered":
      return "Delivery queue has room again";
    case "delivery_terminal":
      return "A delivery failed for good";
    default:
      return null;
  }
}

/** One plain sentence about what happened, naming the record. */
export function activitySentence(entry: Entry, unitSystem: string): string {
  const sentence = recordSentence(entry, unitSystem) ?? UNKNOWN_ACTIVITY;
  return sentence.replace(/^a deleted/u, "A deleted");
}
