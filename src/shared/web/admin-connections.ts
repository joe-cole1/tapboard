import type { SensorJob } from "./admin-taps.ts";
import type { ActionLink, AdminBadge, Blocker, ListFilter, TimeLabel } from "./admin.ts";

export type ConnectionKind =
  | "scale"
  | "json-webhook"
  | "json-polling"
  | "brewfather"
  | "home-assistant"
  | "mqtt"
  | "webhook"
  | "discord"
  | "read-key"
  | "maintenance-key";

/**
 * A key that was just made, with what its page explains. Only the reply to the request that made
 * it carries this. It is never stored, logged or put in an address.
 */
export interface IssuedKey {
  /** What was done, such as "Read key added". */
  readonly title: string;
  readonly name: string;
  readonly href: string;
  readonly kind: "scale" | "json-webhook" | "read-key" | "maintenance-key";
  readonly key: string;
  readonly endpointUrl: string;
  /** The address already holds the key. */
  readonly isInAddress: boolean;
}

export interface ConnectionsView {
  readonly documentTitle: string;
  readonly filter: ListFilter;
  /** Whether there is any connection, whatever the filter shows. */
  readonly hasAny: boolean;
  readonly connections: readonly {
    readonly id: string;
    readonly name: string;
    readonly href: string;
    readonly badge: AdminBadge;
    readonly detail: string;
    /** Its kind, and what it gives or gets. */
    readonly about: string;
  }[];
}

export interface ConnectionKindsView {
  readonly kinds: readonly (ActionLink & { readonly text: string })[];
}

/** A box or a switch of a form. */
export interface Tick {
  readonly name: string;
  readonly label: string;
  readonly checked: boolean;
}

/** All of a kind, or only the ticked ones. */
export interface TargetChoice {
  readonly isChosen: boolean;
  readonly boxes: readonly Tick[];
}

export interface ReadKeyFields {
  readonly name: string;
  readonly taps: TargetChoice;
  readonly equipment: readonly Tick[];
  readonly showMysteryNames: boolean;
}

export interface PollIntervalOption {
  readonly value: number;
  readonly label: string;
}

export interface NewConnectionView {
  readonly documentTitle: string;
  readonly kind: ConnectionKind;
  readonly title: string;
  readonly text: string;
  /** Whether the server can encrypt a password or a key. */
  readonly canStoreSecrets: boolean;
  readonly events: readonly Tick[];
  readonly maxHeaders: number;
  readonly pollIntervals: readonly PollIntervalOption[];
  readonly readKey: ReadKeyFields | null;
}

/** Where a device or a program reaches Tapboard, and the key it uses. */
export interface MachineAccess {
  readonly method: "GET" | "POST";
  readonly endpointUrl: string;
  /** For a JSON webhook only: where its device puts the key. */
  readonly isKeyInAddress: boolean | null;
  readonly keyId: string;
  readonly keyIssued: TimeLabel;
  readonly added: TimeLabel;
}

export interface PollingView {
  readonly revision: string;
  readonly url: string;
  readonly intervalSeconds: number;
  readonly allowPrivateNetwork: boolean;
  readonly headerName: string;
  readonly isHeaderSaved: boolean;
  readonly intervals: readonly PollIntervalOption[];
}

/** What the last message said, and what the mapping makes of it. */
export interface LatestView {
  readonly noun: string;
  readonly mapping: ActionLink;
  readonly isMapped: boolean;
  readonly received: TimeLabel | null;
  readonly nothingYet: string;
  readonly missing: string | null;
  readonly rows: readonly {
    readonly field: string;
    readonly received: string;
    readonly at: TimeLabel | null;
    readonly becomes: string | null;
    readonly goesTo: string;
  }[];
  /** The fields of a last message that has none of the mapped ones. */
  readonly shape: readonly { readonly field: string; readonly type: string }[] | null;
}

export interface BrewfatherView {
  readonly revision: string;
  readonly canStoreSecrets: boolean;
  readonly isKeySaved: boolean;
  readonly statuses: readonly Tick[];
  readonly lastDataUpdate: TimeLabel | null;
  readonly linkedBeverages: number;
  readonly links: {
    readonly refreshed: number;
    readonly waiting: number;
    readonly failed: number;
  };
  readonly oldestRefresh: TimeLabel | null;
  readonly candidates: number;
}

export interface DestinationView {
  readonly revision: string;
  readonly isRequired: boolean;
  /** Absent for a broker, which gets live state only. */
  readonly events: readonly Tick[];
  /** Absent for Home Assistant, which is always allowed on a private network. */
  readonly allowPrivateNetwork: boolean | null;
  readonly webhookMethod: string | null;
  readonly outputs: readonly (ActionLink & { readonly value: string })[];
  /** Whether its address, token or password is saved, in words. Never the value. */
  readonly credential: { readonly isSaved: boolean; readonly label: string };
  readonly broker: {
    readonly url: string;
    readonly username: string;
    readonly isPasswordSaved: boolean;
  } | null;
  readonly maxHeaders: number;
  readonly staticHeaders: readonly { readonly name: string; readonly value: string }[];
  readonly secretHeaders: readonly {
    readonly name: string;
    readonly slot: string;
    readonly label: string;
  }[];
  readonly held: { readonly count: number; readonly until: string } | null;
  readonly waiting: number;
  readonly undelivered: readonly {
    readonly id: string;
    readonly event: string;
    readonly created: TimeLabel;
    readonly problem: string;
  }[];
}

export interface ConnectionHistoryEntry extends TimeLabel {
  readonly badge: AdminBadge;
  readonly sentence: string;
  readonly repeats: string | null;
}

export interface ConnectionView {
  readonly documentTitle: string;
  readonly id: string;
  readonly name: string;
  readonly kind: ConnectionKind;
  readonly kindLabel: string;
  readonly badge: AdminBadge;
  readonly statusNote: string;
  readonly isRemoved: boolean;
  readonly canTest: boolean;
  /** Absent for a kind that only its key turns off. */
  readonly power: { readonly isOn: boolean; readonly revision: string } | null;
  readonly access: MachineAccess | null;
  readonly polling: PollingView | null;
  readonly brewfather: BrewfatherView | null;
  readonly destination: DestinationView | null;
  readonly readKey: (ReadKeyFields & { readonly revision: string }) | null;
  /** A scale's newest readings. */
  readonly readings: readonly {
    readonly label: string;
    readonly value: string;
    readonly goesTo: string;
    readonly received: TimeLabel;
  }[];
  readonly latest: LatestView | null;
  /** Every active Tap, or null for a kind that gives no readings. */
  readonly taps: readonly ConnectionTap[] | null;
  readonly history: readonly ConnectionHistoryEntry[];
  /** Absent for Brewfather, whose key is removed instead. */
  readonly remove: { readonly blockers: readonly Blocker[]; readonly impact: string } | null;
}

/** A Tap, with the devices that it can use for each job. */
export interface ConnectionTap {
  readonly id: string;
  readonly label: string;
  /** The page where its other sensor settings are. */
  readonly href: string;
  /** What this connection does for it, such as "level and flow (second choice, waiting)". */
  readonly roles: string;
  readonly updatedAt: string;
  readonly jobs: readonly SensorJob[];
}

// --- Edit mapping ---

/** One row of the mapping's form, as its fields have it. */
export interface MappingFormRow {
  readonly field: string;
  /** What it is with its unit, such as `total_weight:kg`, or empty while it isn't used. */
  readonly is: string;
  readonly scale: string;
  readonly offset: string;
  /** `tap:1`, `line:1`, `unbound`, or `equipment:` and its name. */
  readonly belongs: string;
}

/** What a mapping in the form would do. It is worked out again as the operator types. */
export interface MappingCheck {
  readonly rows: readonly { readonly problems: readonly string[]; readonly preview: string }[];
  readonly time: { readonly problems: readonly string[]; readonly preview: string };
  /** Jobs that another connection has now, with what can be done about it. */
  readonly taken: readonly {
    readonly name: string;
    readonly text: string;
    readonly answers: readonly { readonly value: string; readonly label: string }[];
  }[];
  /** The mapping as JSON, or empty while something is wrong with it. */
  readonly json: string;
}

/** One field of the last message. Text is never kept, so it only shows that there was some. */
export interface ReceivedField {
  readonly field: string;
  readonly type: string;
  readonly value: string;
  readonly note: string | null;
  /** What a mapping can use it for. Text has no use. */
  readonly use: "value" | "time" | null;
}

export interface ChoiceGroup {
  readonly label: string;
  readonly options: readonly { readonly value: string; readonly label: string }[];
}

export interface MappingView {
  readonly documentTitle: string;
  readonly id: string;
  readonly name: string;
  readonly title: string;
  readonly words: {
    readonly noun: string;
    readonly list: string;
    readonly intro: string;
    readonly previews: string;
    readonly nothing: string;
  };
  readonly revision: string;
  readonly rows: readonly MappingFormRow[];
  readonly maxRows: number;
  /** What a new row belongs to until someone chooses. Empty while there is nothing to map to. */
  readonly firstTarget: string;
  readonly choices: readonly ChoiceGroup[];
  readonly belongs: readonly ChoiceGroup[];
  /** Null for Home Assistant, whose values are always the current ones. */
  readonly timeField: string | null;
  readonly fieldNames: readonly { readonly value: string; readonly label: string }[];
  readonly hasMessage: boolean;
  /** Null for Home Assistant, whose sensors are found by name. */
  readonly received: {
    readonly at: TimeLabel | null;
    readonly fields: readonly ReceivedField[];
  } | null;
  readonly canFindTopics: boolean;
  readonly check: MappingCheck;
}

/** A mapping file, as rows for the form. */
export interface LoadedMapping {
  readonly timeField: string;
  readonly rows: readonly MappingFormRow[];
}

// --- Filter, message format and live state ---

interface OutputView {
  readonly documentTitle: string;
  readonly id: string;
  readonly name: string;
  readonly revision: string;
}

export interface FilterView extends OutputView {
  readonly taps: TargetChoice;
  /** What only a connection that gets events can choose; null for a broker. */
  readonly events: {
    readonly equipment: TargetChoice;
    readonly severities: readonly { readonly value: string; readonly label: string }[];
    readonly minSeverity: string;
    readonly quiet: {
      readonly isOn: boolean;
      readonly from: string;
      readonly until: string;
      readonly isUrgentSent: boolean;
    };
    readonly timeZone: string;
  } | null;
}

/** What a message in this format looks like, or why there is none. */
export interface FormatCheck {
  readonly event: FormatPreview;
  readonly state: FormatPreview;
}

export interface FormatPreview {
  readonly problem: string | null;
  readonly message: string | null;
  readonly nothing: string;
}

interface Templates {
  readonly eventTemplate: string;
  readonly stateTemplate: string;
  readonly omitEmpty: boolean;
}

export interface FormatView extends OutputView, Templates {
  readonly payloadFormat: string;
  readonly formats: readonly { readonly value: string; readonly label: string }[];
  readonly showMysteryNames: boolean;
  readonly starts: readonly (Templates & {
    readonly key: string;
    readonly label: string;
    readonly note: string;
  })[];
  readonly maxTemplateKb: number;
  readonly fields: readonly {
    readonly name: string;
    readonly meaning: string;
    readonly where: string;
  }[];
  readonly eventSamples: readonly { readonly value: string; readonly label: string }[];
  readonly stateSamples: readonly { readonly value: string; readonly label: string }[];
  readonly isLiveStateOn: boolean;
  readonly check: FormatCheck;
}

export interface LiveStateView extends OutputView {
  readonly isOn: boolean;
  /** Why none is sent with this message format. */
  readonly blocked: "discord" | "no-template" | null;
  readonly isFiltered: boolean;
  readonly equipment: readonly Tick[];
  readonly units: string;
  readonly temperatureUnit: string;
  readonly minPercent: string;
  readonly minTemperature: string;
  readonly minGap: string;
  readonly repeat: string;
  /** Null for a webhook, which has this under Message format. */
  readonly showMysteryNames: boolean | null;
  readonly broker: {
    readonly topicWord: string;
    readonly discovery: boolean;
    readonly topics: readonly { readonly label: string; readonly topic: string }[];
  } | null;
  readonly homeAssistant: {
    readonly automation: string;
    /** Null while live state is off, and empty while there is nothing to show. */
    readonly yaml: string | null;
  } | null;
}
