import { validationError } from "../../shared/validation.ts";
import { BEER_TAXONOMY, CIDER_TAXONOMY, MEAD_TAXONOMY } from "./catalog-data.ts";

export type JudgingFormat = "beer" | "mead" | "cider";
export type Edition = "beer-2021" | "mead-2026" | "cider-2025-v2";
type Declaration = { key: string; label: string; required: boolean; options?: readonly string[] };

function field(
  key: string,
  label: string,
  required = true,
  options?: readonly string[],
): Declaration {
  return { key, label, required, ...(options ? { options } : {}) };
}

const base = field("base", "Base style");
const character = field("character", "Base style or target character");
const process = field("process", "Special process or ingredients");
const fruit = field("fruit", "Fruit used");
const spice = field("spice", "Spices, herbs or vegetables");
const wood = field("wood", "Wood type");
const optionalWood = field("wood", "Noticeable wood or barrel character", false);
const toast = field("toast", "Toast or char level", false);
const colors = ["Pale", "Dark"];
const heat = field("heat", "Heat level if spicy", false, ["Mild", "Medium", "Hot"]);
const carbonation = field("carbonation", "Carbonation", true, ["Still", "Petillant", "Sparkling"]);
const strengths = ["Hydromel", "Standard", "Sack"];
const sweetness = ["Dry", "Semi-dry", "Medium", "Semi-sweet", "Sweet"];
const fruitVarieties = field("varieties", "Apple or pear varieties", false);
const allergens = field("allergens", "Potential allergens, if any", false);
const stats = [
  field("og", "Starting gravity"),
  field("fg", "Final gravity or residual sugar"),
  field("abv", "Alcohol by volume"),
];
const ciderSweet = (values: readonly string[] = sweetness) =>
  field("sweetness", "Sweetness", true, values);
const meadSweet = (values: readonly string[] = ["Dry", "Semi-sweet", "Sweet"]) =>
  field("sweetness", "Sweetness", true, values);
const meadCommon = [carbonation, field("strength", "Strength", true, strengths)];
const meadOptional = [field("honey", "Honey varieties", false), optionalWood, allergens];

const beerDeclarations: Readonly<Record<string, readonly Declaration[]>> = {
  "10A": [field("yeast", "Rouse yeast before serving", false, ["Yes", "No"])],
  "10C": [field("color", "Color", true, colors)],
  "21B": [
    field("strength", "Strength", true, ["Session", "Standard", "Double"]),
    field("specialty", "Specialty type or defining character"),
  ],
  "23F": [
    fruit,
    field("carbonation", "Carbonation", true, ["Low", "Medium", "High"]),
    field("sweetness", "Sweetness", true, ["Low or none", "Medium", "High"]),
  ],
  "24C": [field("color", "Color", true, ["Blond", "Amber", "Brown"])],
  "25B": [
    field("strength", "Strength", true, ["Table", "Standard", "Super"]),
    field("color", "Color", true, colors),
    field("grain", "Character grains", false),
  ],
  "27": [field("historical", "Historical style and description")],
  "28A": [character, field("brett", "Brett strains", false)],
  "28B": [field("culture", "Yeast or bacteria"), character],
  "28C": [process, field("culture", "Yeast or bacteria"), character],
  "29A": [fruit, character],
  "29B": [fruit, spice, character],
  "29C": [fruit, process, character],
  "29D": [field("grape", "Type of grape"), field("base", "Base style", false)],
  "30A": [spice, character],
  "30B": [spice, character],
  "30C": [field("additions", "Spices, sugars, fruit or additional fermentables"), character],
  "30D": [spice, process, character],
  "31A": [field("grain", "Alternative grain used"), character],
  "31B": [field("sugar", "Alternative sugar used"), character],
  "32A": [base, field("smoke", "Noticeable varietal wood or smoke", false)],
  "32B": [field("smoke", "Noticeable varietal wood or smoke", false), process, character],
  "33A": [
    wood,
    toast,
    character,
    field("woodCharacter", "Sensory contribution of unusual wood", false),
  ],
  "33B": [
    field("alcohol", "Character from additional alcohol"),
    optionalWood,
    character,
    field("ingredientCharacter", "Sensory contribution of unusual wood or ingredients", false),
  ],
  "34A": [
    field("commercial", "Commercial beer name"),
    field("statistics", "Vital statistics"),
    field("concept", "Sensory description or ingredients"),
  ],
  "34B": [base, process],
  "34C": [
    process,
    field("statistics", "Vital statistics"),
    field("concept", "Sensory description or ingredients"),
  ],
};

const meadDeclarations: Readonly<Record<string, readonly Declaration[]>> = {
  M1A: [...meadCommon, meadSweet(["Dry"])],
  M1B: [...meadCommon, meadSweet(["Semi-sweet"])],
  M1C: [...meadCommon, meadSweet(["Sweet"])],
  M2A: [...meadCommon, meadSweet(), fruit],
  M2B: [...meadCommon, meadSweet(), fruit],
  M2C: [...meadCommon, meadSweet(), fruit],
  M2D: [...meadCommon, meadSweet(), fruit],
  M2E: [...meadCommon, meadSweet(), fruit],
  M3A: [...meadCommon, meadSweet(), spice],
  M3B: [
    ...meadCommon,
    meadSweet(),
    field("vegetables", "Vegetables used"),
    field("spice", "Perceivable herbs or spices, if added", false),
    heat,
  ],
  M3C: [...meadCommon, meadSweet(), fruit, spice, heat],
  M4A: [...meadCommon, meadSweet(), field("base", "Base beer style or ingredients", false)],
  M4B: [
    ...meadCommon,
    meadSweet(),
    field("additions", "Fruit or spices, if added", false),
    field("base", "Base mead style", false),
  ],
  M4C: [
    meadSweet(),
    field("polish", "Polish mead variety", true, ["Czwórniak", "Trójniak", "Dwójniak", "Półtorak"]),
    field("additions", "Special ingredients, if added", false),
  ],
  M4D: [
    ...meadCommon,
    meadSweet(),
    base,
    wood,
    toast,
    field("baseDetails", "Declarations required by the base style"),
  ],
  M4E: [
    ...meadCommon,
    meadSweet(),
    base,
    field("barrel", "Barrel type and prior contents"),
    field("baseDetails", "Declarations required by the base style"),
  ],
  M4F: [...meadCommon, meadSweet(), process],
};

const ciderDeclarations: Readonly<Record<string, readonly Declaration[]>> = {
  C1C: [ciderSweet(sweetness.slice(0, 4))],
  C1D: [ciderSweet(sweetness.slice(2))],
  C1E: [ciderSweet(sweetness.slice(0, 3))],
  C2A: [
    ciderSweet(),
    field("barrel", "Barrel fermentation or aging", true, [
      "None",
      "Fermented",
      "Aged",
      "Fermented and aged",
    ]),
  ],
  C2C: stats,
  C2D: stats,
  C3A: [
    ciderSweet(),
    fruit,
    field("base", "Base style", false),
    field("fruitColor", "Added fruit color", false),
  ],
  C3B: [
    ciderSweet(),
    spice,
    field("hopVarieties", "Hop varieties, if used", false),
    field("base", "Base style", false),
  ],
  C3C: [ciderSweet(), process, field("base", "Base style or concept", false)],
  C4C: stats,
  C4D: [ciderSweet(), process, field("base", "Base style or concept", false)],
};

export interface Style {
  id: string;
  code: string;
  name: string;
  parent: string;
  kind: "standard" | "historical" | "specialty" | "local" | "provisional";
  declarations: readonly Declaration[];
  url: string;
}

export interface Catalog {
  edition: Edition;
  title: string;
  source: string;
  categories: readonly { code: string; name: string }[];
  styles: readonly Style[];
}

const slug = (value: string) =>
  value
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-|-$/gu, "");

function declarations(
  format: JudgingFormat,
  code: string,
  name: string,
  kind: Style["kind"],
): readonly Declaration[] {
  if (format === "mead")
    return [
      ...meadDeclarations[code]!,
      ...meadOptional.filter(
        (item) => !meadDeclarations[code]!.some(({ key }) => key === item.key),
      ),
    ];
  if (format === "cider")
    return [carbonation, ...(ciderDeclarations[code] ?? [ciderSweet()]), fruitVarieties, allergens];
  if (kind === "historical")
    return name === "Kellerbier"
      ? [
          field("base", "Base style", true, [
            "German Pils",
            "Munich Helles",
            "Märzen",
            "Munich Dunkel",
          ]),
        ]
      : [];
  if (kind === "specialty") return [beerDeclarations["21B"]![0]!];
  return beerDeclarations[code] ?? [];
}

function catalog(
  format: JudgingFormat,
  edition: Edition,
  title: string,
  source: string,
  data: string,
): Catalog {
  const categories: { code: string; name: string }[] = [];
  const styles: Style[] = [];
  for (const line of data.split("\n")) {
    const [code, name, classification] = line.split("|") as [string, string, Style["kind"]?];
    if (!classification && /^(?:[MC]?\d+|X)$/u.test(code) && code !== "27") {
      categories.push({ code, name });
      continue;
    }
    if (code === "27" && !classification) categories.push({ code, name });
    const kind = classification ?? "standard";
    const parent = code.startsWith("X") ? "X" : code === "27" ? "27" : code.slice(0, -1);
    styles.push({
      code,
      name,
      kind,
      parent,
      id: classification && classification !== "local" ? code + "/" + slug(name) : code,
      url: kind === "provisional" ? "https://www.bjcp.org/provisional-styles/" : source,
      declarations: declarations(format, code, name, kind),
    });
  }
  return { edition, title, source, categories, styles };
}

const bjcp = "https://www.bjcp.org/wp-content/uploads/";
export const CATALOGS: Readonly<Record<JudgingFormat, Catalog>> = {
  beer: catalog(
    "beer",
    "beer-2021",
    "2021 Beer",
    bjcp + "2025/02/2021_Guidelines_Beer_1.25.pdf",
    BEER_TAXONOMY,
  ),
  mead: catalog(
    "mead",
    "mead-2026",
    "2026 Mead",
    bjcp + "2026/08/2026_Guidelines_Mead-final.pdf",
    MEAD_TAXONOMY,
  ),
  cider: catalog(
    "cider",
    "cider-2025-v2",
    "2025 Cider and Perry v2",
    bjcp + "2026/08/2025_Guidelines_Cider_v2_final.pdf",
    CIDER_TAXONOMY,
  ),
};

export const HISTORICAL_STYLES: Readonly<Record<JudgingFormat, Readonly<Record<string, string>>>> =
  {
    beer: {
      "german-pilsner-pils": "5D",
      "standard-ordinary-bitter": "11A",
      "extra-special-strong-bitter-english-pale-ale": "11C",
      "southern-english-brown": "27/london-brown-ale",
      "northern-english-brown-ale": "13B",
      "robust-porter": "20A",
      "dusseldorf-altbier": "7B",
    },
    mead: {
      "semi-sweet-traditional-mead": "M1B",
      "dry-traditional-mead": "M1A",
      "sweet-traditional-mead": "M1C",
    },
    cider: {
      "common-cider": "C1A",
      "new-world-cider": "C1A",
      "new-world-perry": "C4A",
      "traditional-perry": "C4B",
    },
  };

export const STYLE_ALIASES: Readonly<Record<JudgingFormat, Readonly<Record<string, string>>>> = {
  beer: {
    hefeweizen: "10A",
    "german-pilsner": "5D",
    "oktoberfest-marzen": "6A",
    "new-england-ipa": "21C",
    neipa: "21C",
    kolsch: "5B",
    "english-barleywine": "17D",
  },
  mead: { "semisweet-mead": "M1B" },
  cider: {},
};

export function suggestedStyle(
  format: JudgingFormat,
  name: string | null,
  code?: string | null,
): Style | undefined {
  const { styles } = CATALOGS[format];
  const key = slug(name ?? "");
  const exactCode = styles.find((style) => style.id === code?.trim().toUpperCase());
  const exactName = styles.filter(
    (style) => slug(style.name) === key && style.kind !== "provisional",
  );
  // Imported codes from older editions can conflict with a current name.
  if (exactCode && (!key || slug(exactCode.name) === key)) return exactCode;
  if (exactName.length === 1) return exactName[0];
  const mapped = STYLE_ALIASES[format][key] ?? HISTORICAL_STYLES[format][key];
  return styles.find(({ id }) => id === mapped);
}

export function readDeclarations(style: Style, fields: Readonly<Record<string, string>>) {
  const values: Record<string, string> = {};
  for (const { key, required, options, label } of style.declarations) {
    const value = fields["declaration." + key]?.trim() || (required ? "Unknown" : "");
    if (value.length > 500 || (options && value && value !== "Unknown" && !options.includes(value)))
      throw validationError("declaration." + key, "Check the declaration for " + label + ".");
    if (value) values[key] = value;
  }
  return values;
}
