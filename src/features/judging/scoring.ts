import { validationError } from "../../shared/validation.ts";
import type { JudgingFormat } from "./catalog.ts";

const aroma = {
  key: "aroma",
  label: "Aroma",
  guidance: "Describe the first impression and how it changes as you smell the sample again.",
};
const appearance = {
  key: "appearance",
  label: "Appearance",
  guidance: "Consider color, clarity and the presentation appropriate to the entry.",
};
const flavor = {
  key: "flavor",
  label: "Flavor",
  guidance: "Consider balance, fermentation character, finish and aftertaste.",
};
const mouthfeel = {
  key: "mouthfeel",
  label: "Mouthfeel",
  guidance: "Consider body, carbonation, warmth and texture.",
  max: 5,
};
const overall = {
  key: "overall",
  label: "Overall Impression",
  guidance: "Describe what works well and, where appropriate, how the entry could improve.",
  max: 10,
};
const commonFaults = [
  "Acetaldehyde",
  "Acetic",
  "Astringent",
  "Diacetyl",
  "Medicinal",
  "Oxidized",
  "Solvent",
  "Sulfur",
];
const commonScales = ["Style match", "Technical quality", "Overall appeal"];

export const SCORESHEETS = {
  beer: {
    revision: "beer-1",
    categories: [
      { ...aroma, max: 12 },
      { ...appearance, max: 3 },
      { ...flavor, max: 20 },
      mouthfeel,
      overall,
    ],
    descriptors: [
      "Malt",
      "Bread",
      "Toast",
      "Caramel",
      "Roast",
      "Hops",
      "Citrus",
      "Floral",
      "Resin",
      "Tropical fruit",
      "Esters",
      "Spice",
      "Smoke",
      "Wood",
    ],
    faults: [
      ...commonFaults,
      "Chlorophenol",
      "DMS",
      "Grassy",
      "Lightstruck",
      "Metallic",
      "Musty",
      "Yeasty",
    ],
    scales: commonScales,
    reference: "https://www.bjcp.org/wp-content/uploads/2011/11/SCP_BeerScoreSheet.pdf",
  },
  mead: {
    revision: "mead-1",
    categories: [
      { ...aroma, label: "Aroma / Bouquet", max: 10 },
      { ...appearance, max: 6 },
      { ...flavor, label: "Flavor and Mouthfeel", max: 24 },
      overall,
    ],
    descriptors: [
      "Honey",
      "Floral",
      "Herbal",
      "Fruit",
      "Stone fruit",
      "Berry",
      "Spice",
      "Wood",
      "Vanilla",
      "Caramel",
      "Tannin",
      "Alcohol warmth",
    ],
    faults: [...commonFaults, "Cloying", "Harsh alcohol", "Raw honey", "Yeasty"],
    scales: [...commonScales, "Sweetness", "Carbonation", "Body"],
    reference: "https://www.bjcp.org/wp-content/uploads/2011/11/SCP_MeadScoreSheet.pdf",
  },
  cider: {
    revision: "cider-1",
    categories: [
      { ...aroma, label: "Aroma / Bouquet", max: 10 },
      { ...appearance, max: 6 },
      { ...flavor, label: "Flavor and Mouthfeel", max: 24 },
      overall,
    ],
    descriptors: [
      "Apple",
      "Pear",
      "Stone fruit",
      "Citrus",
      "Floral",
      "Spice",
      "Tannin",
      "Malic acidity",
      "Caramel",
      "Wood",
      "Earthy",
    ],
    faults: [...commonFaults, "Bitter finish", "Cloying", "Mousy", "Phenolic", "Ropy"],
    scales: [...commonScales, "Sweetness", "Carbonation", "Tannin", "Acidity"],
    reference: "https://www.bjcp.org/wp-content/uploads/2011/11/SCP_CiderScoreSheet.pdf",
  },
} as const;

export const SERVING_FORMATS = ["Bottle", "Can", "Draft", "Keg", "Other"] as const;
export type ServingFormat = (typeof SERVING_FORMATS)[number];
export const INTENSITIES = ["Present", "Low", "Medium", "High"] as const;
export const SCALE_LEVELS = ["Low", "Medium", "High"] as const;

export const JUDGE_STATUSES = [
  "Apprentice",
  "Recognized",
  "Certified",
  "National",
  "Master",
  "Grand Master",
  "Honorary Master",
  "Honorary Grand Master",
  "Mead Judge",
  "Cider Judge",
  "Provisional Judge",
  "Rank pending",
  "Affiliated Judge",
  "Non-BJCP Judge",
] as const;
export const QUALIFICATIONS = [
  "Mead endorsement",
  "Cider endorsement",
  "Professional brewer",
  "Professional meadmaker",
  "Professional cidermaker",
  "Sensory training",
  "Other credentials",
] as const;

export interface JudgeProfile {
  displayName: string;
  realName: string;
  bjcpId: string;
  email: string;
  status: string;
  qualifications: string[];
  otherCredentials: string;
}

export interface Sheet {
  scores: Record<string, number>;
  observations: Record<string, string>;
  descriptors: Record<string, string>;
  faults: Record<string, string>;
  supplementary: Record<string, string>;
  inspection: string;
  styleGuess: string;
}

export function textField(
  value: string | undefined,
  name: string,
  max: number,
  required = false,
): string {
  const text = value?.trim() ?? "";
  if (text.length > max) throw validationError(name, "Enter at most " + max + " characters.");
  if (required && !text) throw validationError(name, "Complete this field.");
  return text;
}

export function readJudge(fields: Readonly<Record<string, string>>): JudgeProfile {
  const status = textField(fields.judgeStatus, "judgeStatus", 80);
  if (status && !JUDGE_STATUSES.some((choice) => choice === status))
    throw validationError("judgeStatus", "Choose a listed rank or status.");
  const email = textField(fields.email, "email", 254);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email))
    throw validationError("email", "Enter an email address.");
  return {
    displayName: textField(fields.displayName, "displayName", 80, true),
    realName: textField(fields.realName, "realName", 100),
    bjcpId: textField(fields.bjcpId, "bjcpId", 30),
    email,
    status,
    qualifications: QUALIFICATIONS.filter((value) => fields["qualification." + value] === "1"),
    otherCredentials: textField(fields.otherCredentials, "otherCredentials", 200),
  };
}

export function wholePoint(value: string | undefined, maximum: number, field: string) {
  if (value === undefined || !/^(?:0|[1-9]\d*)$/u.test(value) || Number(value) > maximum)
    throw validationError(field, "Choose a whole number from 0 to " + maximum + ".");
  return Number(value);
}

function selections(
  fields: Readonly<Record<string, string>>,
  prefix: string,
  vocabulary: readonly string[],
  levels: readonly string[],
) {
  const selected: Record<string, string> = {};
  for (const name of vocabulary) {
    const key = prefix + "." + name;
    const value = fields[key];
    if (!value) continue;
    if (!levels.includes(value)) throw validationError(key, "Choose a listed intensity.");
    selected[name] = value;
  }
  return selected;
}

export function readSheet(
  format: JudgingFormat,
  serving: ServingFormat,
  fields: Readonly<Record<string, string>>,
): Sheet {
  const definition = SCORESHEETS[format];
  const scores: Record<string, number> = {};
  const observations: Record<string, string> = {};
  for (const { key, max } of definition.categories) {
    scores[key] = wholePoint(fields["score." + key], max, "score." + key);
    observations[key] = textField(
      fields["observation." + key],
      "observation." + key,
      4000,
      key === "overall",
    );
  }
  return {
    scores,
    observations,
    descriptors: selections(fields, "descriptor", definition.descriptors, INTENSITIES),
    faults: selections(fields, "fault", definition.faults, INTENSITIES),
    supplementary: selections(fields, "scale", definition.scales, SCALE_LEVELS),
    inspection:
      serving === "Bottle" || serving === "Can"
        ? textField(fields.inspection, "inspection", 1000)
        : "",
    styleGuess: textField(fields.styleGuess, "styleGuess", 100),
  };
}

export function scoreTotal(sheet: Sheet) {
  return Object.values(sheet.scores).reduce((sum, value) => sum + value, 0);
}

export const QUALITY_BANDS = [
  { minimum: 45, label: "Outstanding" },
  { minimum: 38, label: "Excellent" },
  { minimum: 30, label: "Very Good" },
  { minimum: 21, label: "Good" },
  { minimum: 14, label: "Fair" },
  { minimum: 0, label: "Problematic" },
] as const;

export function classification(score: number) {
  return QUALITY_BANDS.find(({ minimum }) => score >= minimum)?.label ?? "Problematic";
}

export const DISCUSSION_SPREAD = 7;
export const COURTESY_MINIMUM = 13;

export function judgingStatistics(
  sheets: readonly { total: number; sheet: Sheet }[],
  consensus: number | null,
) {
  if (!sheets.length) return null;
  const scores = sheets.map(({ total }) => total).sort((left, right) => left - right);
  const count = scores.length;
  const sum = scores.reduce((acc, score) => acc + score, 0);
  const minimum = scores[0]!;
  const maximum = scores.at(-1)!;
  const headline = consensus ?? Math.floor((sum * 2 + count) / (count * 2));
  const categorySums: Record<string, number> = {};
  for (const { sheet } of sheets) {
    for (const [key, value] of Object.entries(sheet.scores))
      categorySums[key] = (categorySums[key] ?? 0) + value;
  }
  return {
    count,
    sum,
    average: sum / count,
    consensus,
    headline,
    classification: classification(headline),
    median: (scores[Math.floor((count - 1) / 2)]! + scores[Math.floor(count / 2)]!) / 2,
    minimum,
    maximum,
    spread: maximum - minimum,
    discuss: maximum - minimum > DISCUSSION_SPREAD,
    categories: Object.fromEntries(
      Object.entries(categorySums).map(([key, value]) => [key, value / count]),
    ),
  };
}
