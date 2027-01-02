import type { Stop, TastingAxis } from "../story/flavor/recipe-flavor.ts";

type Range = readonly [min: number, max: number];
type StyleBar = readonly [first: Stop, last: Stop, sentence: string];

export interface BeerStyle {
  readonly code: string;
  readonly name: string;
  readonly aliases?: readonly string[];
  readonly source: string;
  readonly og: Range;
  readonly fg: Range;
  readonly ibu: Range;
  readonly srm: readonly Range[];
  readonly abv: readonly Range[];
  readonly words: readonly string[];
  readonly bars: Readonly<
    Record<"bitterness" | "body" | "finish" | "hopAroma", StyleBar> &
      Partial<Record<"roast" | "tartness", StyleBar>>
  >;
}

// Published 2021 ranges. Bar stops and tasting prompts are Tapboard's sensory guidance.
export const BEER_STYLES: readonly BeerStyle[] = [
  {
    code: "1D",
    name: "American Wheat Beer",
    source: "https://www.bjcp.org/style/2021/1/1D/american-wheat-beer/",
    og: [1.04, 1.055],
    fg: [1.008, 1.013],
    ibu: [15, 30],
    srm: [[3, 6]],
    abv: [[4, 5.5]],
    words: ["bready", "citrus", "floral", "spicy"],
    bars: {
      bitterness: [1, 2, "Bitterness can gently frame the wheat or linger past it."],
      body: [1, 2, "Wheat can give this light-bodied beer a soft cushion."],
      finish: [1, 3, "The wheat can finish crisp or leave a little sweetness."],
      hopAroma: [1, 2, "Citrus, flowers, or spice can sit behind the wheat."],
    },
  },
  {
    code: "2A",
    name: "International Pale Lager",
    source: "https://www.bjcp.org/style/2021/2/2A/international-pale-lager/",
    og: [1.042, 1.05],
    fg: [1.008, 1.012],
    ibu: [18, 25],
    srm: [[2, 6]],
    abv: [[4.5, 6]],
    words: ["bready", "floral", "herbal", "spicy"],
    bars: {
      bitterness: [1, 2, "The hops give the pale malt a modest edge."],
      body: [1, 2, "Carbonation keeps the body feeling light and brisk."],
      finish: [1, 1, "It finishes dry, with a brief trace of grain."],
      hopAroma: [0, 2, "Some versions have a light floral or herbal lift."],
    },
  },
  {
    code: "4A",
    name: "Munich Helles",
    source: "https://www.bjcp.org/style/2021/4/4A/munich-helles/",
    og: [1.044, 1.048],
    fg: [1.006, 1.012],
    ibu: [16, 22],
    srm: [[3, 5]],
    abv: [[4.7, 5.4]],
    words: ["bready", "floral", "herbal", "spicy"],
    bars: {
      bitterness: [1, 1, "A gentle hop edge leaves the malt in front."],
      body: [2, 2, "The malt gives a rounded, medium body."],
      finish: [1, 1, "The grain can taste sweet up front and still finish dry."],
      hopAroma: [1, 1, "A little herbal or floral hop aroma backs up the malt."],
    },
  },
  {
    code: "4B",
    name: "Festbier",
    source: "https://www.bjcp.org/style/2021/4/4B/festbier/",
    og: [1.054, 1.057],
    fg: [1.01, 1.012],
    ibu: [18, 25],
    srm: [[4, 6]],
    abv: [[5.8, 6.3]],
    words: ["bready", "toasty", "herbal", "floral"],
    bars: {
      bitterness: [1, 2, "The hops support the malt and stay in the background."],
      body: [2, 2, "The body is medium, with a soft, slightly creamy feel."],
      finish: [2, 2, "The finish stays brisk and leaves a little malt flavor."],
      hopAroma: [1, 1, "A light herbal or floral note sits behind the bread and toast."],
    },
  },
  {
    code: "4C",
    name: "Helles Bock",
    source: "https://www.bjcp.org/style/2021/4/4C/helles-bock/",
    og: [1.064, 1.072],
    fg: [1.011, 1.018],
    ibu: [23, 35],
    srm: [[6, 9]],
    abv: [[6.3, 7.4]],
    words: ["bready", "toasty", "herbal", "spicy"],
    bars: {
      bitterness: [2, 2, "A firm hop edge balances the extra malt."],
      body: [2, 2, "The body stays medium as the strength rises."],
      finish: [1, 2, "It dries out while malt and hops are still apparent."],
      hopAroma: [0, 1, "A light spicy or herbal note is optional."],
    },
  },
  {
    code: "5B",
    name: "Kölsch",
    source: "https://www.bjcp.org/style/2021/5/5B/kolsch/",
    og: [1.044, 1.05],
    fg: [1.007, 1.011],
    ibu: [18, 30],
    srm: [[3.5, 5]],
    abv: [[4.4, 5.2]],
    words: ["bready", "honey", "pear", "floral"],
    bars: {
      bitterness: [1, 2, "Bitterness rises just enough to keep the malt and fruit in balance."],
      body: [1, 2, "The body feels soft and fairly light."],
      finish: [1, 1, "The finish is dry with a gentle snap."],
      hopAroma: [0, 1, "A faint floral or herbal aroma can come through."],
    },
  },
  {
    code: "6A",
    name: "Märzen",
    aliases: ["American-Style Maerzen/Oktoberfest"],
    source: "https://www.bjcp.org/style/2021/6/6A/marzen/",
    og: [1.054, 1.06],
    fg: [1.01, 1.014],
    ibu: [18, 24],
    srm: [[8, 17]],
    abv: [[5.6, 6.3]],
    words: ["bready", "toasty"],
    bars: {
      bitterness: [1, 2, "The hops bring the toasted malt into balance."],
      body: [2, 3, "A creamy texture can make the medium body feel fuller."],
      finish: [1, 1, "Toasted bread lingers after the sweetness drops away."],
      hopAroma: [0, 1, "A faint herbal or floral note is enough."],
    },
  },
  {
    code: "7A",
    name: "Vienna Lager",
    source: "https://www.bjcp.org/style/2021/7/7A/vienna-lager/",
    og: [1.048, 1.055],
    fg: [1.01, 1.014],
    ibu: [18, 30],
    srm: [[9, 15]],
    abv: [[4.7, 5.5]],
    words: ["toasty", "bready", "floral"],
    bars: {
      bitterness: [2, 2, "A firm hop edge balances the toasted malt."],
      body: [1, 2, "The body is fairly light, with a little roundness."],
      finish: [1, 1, "Toasted malt and hop bitterness linger in a dry finish."],
      hopAroma: [0, 1, "Floral or spicy hop aroma can be faint or absent."],
    },
  },
  {
    code: "7B",
    name: "Altbier",
    source: "https://www.bjcp.org/style/2021/7/7B/altbier/",
    og: [1.044, 1.052],
    fg: [1.008, 1.014],
    ibu: [25, 50],
    srm: [[9, 17]],
    abv: [[4.3, 5.5]],
    words: ["bready", "toasty", "nutty", "spicy"],
    bars: {
      bitterness: [2, 3, "Firm bitterness holds its own against the bread-crust malt."],
      body: [2, 2, "The body feels smooth and firmly medium."],
      finish: [1, 2, "It dries toward a lasting nutty, bitter aftertaste."],
      hopAroma: [1, 2, "Spicy or floral hops sit alongside toasted malt."],
    },
  },
  {
    code: "10A",
    name: "Weissbier",
    source: "https://www.bjcp.org/style/2021/10/10A/weissbier/",
    og: [1.044, 1.053],
    fg: [1.008, 1.014],
    ibu: [8, 15],
    srm: [[2, 6]],
    abv: [[4.3, 5.6]],
    words: ["banana", "clove", "bready", "vanilla"],
    bars: {
      bitterness: [0, 1, "Bitterness stays low enough for wheat and yeast to lead."],
      body: [1, 2, "Lively carbonation gives the wheat a fluffy feel."],
      finish: [1, 1, "Banana can suggest sweetness even as the finish dries out."],
      hopAroma: [0, 1, "Any hop aroma stays behind the banana and clove."],
    },
  },
  {
    code: "12A",
    name: "British Golden Ale",
    source: "https://www.bjcp.org/style/2021/12/12A/british-golden-ale/",
    og: [1.038, 1.053],
    fg: [1.006, 1.012],
    ibu: [20, 45],
    srm: [[2, 5]],
    abv: [[3.8, 5]],
    words: ["citrus", "floral", "herbal", "earthy", "biscuit"],
    bars: {
      bitterness: [2, 3, "Hop bitterness stays clear through the last sip."],
      body: [1, 2, "The body stays light enough for a refreshing pint."],
      finish: [1, 2, "A light malt note gives way to a dry hop finish."],
      hopAroma: [1, 3, "Floral or earthy hops can lead, and citrusy versions fit too."],
    },
  },
  {
    code: "15A",
    name: "Irish Red Ale",
    source: "https://www.bjcp.org/style/2021/15/15A/irish-red-ale/",
    og: [1.036, 1.046],
    fg: [1.01, 1.014],
    ibu: [18, 28],
    srm: [[9, 14]],
    abv: [[3.8, 5]],
    words: ["toffee", "caramel", "biscuit", "toasty", "earthy"],
    bars: {
      bitterness: [1, 2, "A little roasted grain can sharpen the gentle hop edge."],
      body: [1, 2, "The body is smooth and fairly light."],
      finish: [1, 2, "Soft toffee can give way to dry, toasted grain."],
      hopAroma: [0, 1, "A faint earthy or floral aroma sometimes comes through."],
      roast: [0, 1, "A trace of roasted grain can dry the finish."],
    },
  },
  {
    code: "17C",
    name: "Wee Heavy",
    source: "https://www.bjcp.org/style/2021/17/17C/wee-heavy/",
    og: [1.07, 1.13],
    fg: [1.018, 1.04],
    ibu: [17, 35],
    srm: [[14, 25]],
    abv: [[6.5, 10]],
    words: ["toffee", "caramel", "toasty", "dark fruit", "bready"],
    bars: {
      bitterness: [0, 1, "The rich malt makes the hop bitterness feel restrained."],
      body: [3, 4, "The body can feel full and chewy."],
      finish: [2, 4, "Caramel can linger sweetly or dry out with warmth and grain."],
      hopAroma: [0, 1, "The malt generally leaves little room for hop aroma."],
      roast: [0, 1, "A trace of roast can show up at the end."],
    },
  },
  {
    code: "18A",
    name: "Blonde Ale",
    source: "https://www.bjcp.org/style/2021/18/18A/blonde-ale/",
    og: [1.038, 1.054],
    fg: [1.008, 1.013],
    ibu: [15, 28],
    srm: [[3, 6]],
    abv: [[3.8, 5.5]],
    words: ["bready", "biscuit", "honey", "floral", "citrus"],
    bars: {
      bitterness: [1, 2, "The hops leave the balance even or slightly malty."],
      body: [1, 2, "The body is smooth and stays on the lighter side."],
      finish: [1, 2, "The finish can be dry or leave a soft grain note."],
      hopAroma: [1, 2, "Floral, citrus, or spicy hops can add a gentle lift."],
    },
  },
  {
    code: "18B",
    name: "American Pale Ale",
    source: "https://www.bjcp.org/style/2021/18/18B/american-pale-ale/",
    og: [1.045, 1.06],
    fg: [1.01, 1.015],
    ibu: [30, 50],
    srm: [[5, 10]],
    abv: [[4.5, 6.2]],
    words: ["citrus", "pine", "floral", "tropical fruit", "bready"],
    bars: {
      bitterness: [2, 3, "The hops leave a clear, lasting bite over the malt."],
      body: [1, 2, "A light to medium body keeps the hops easy to drink."],
      finish: [1, 2, "It finishes clean, with late hops lingering as the malt fades."],
      hopAroma: [2, 3, "Citrus, pine, or fruit can lead the aroma."],
    },
  },
  {
    code: "19A",
    name: "American Amber Ale",
    source: "https://www.bjcp.org/style/2021/19/19A/american-amber-ale/",
    og: [1.045, 1.06],
    fg: [1.01, 1.015],
    ibu: [25, 40],
    srm: [[10, 17]],
    abv: [[4.5, 6.2]],
    words: ["caramel", "toasty", "biscuit", "citrus", "pine"],
    bars: {
      bitterness: [2, 3, "A firm hop edge can range from a counterweight to the leading flavor."],
      body: [2, 3, "The malt gives the beer a rounded, sometimes fuller body."],
      finish: [1, 2, "Caramel flavor can linger through an otherwise dry finish."],
      hopAroma: [1, 2, "Citrus or pine may stand out or sit behind caramel."],
    },
  },
  {
    code: "20A",
    name: "American Porter",
    source: "https://www.bjcp.org/style/2021/20/20A/american-porter/",
    og: [1.05, 1.07],
    fg: [1.012, 1.018],
    ibu: [25, 50],
    srm: [[22, 40]],
    abv: [[4.8, 6.5]],
    words: ["chocolate", "coffee", "toffee", "caramel", "earthy"],
    bars: {
      bitterness: [2, 3, "Dark malt can sharpen an already noticeable hop bitterness."],
      body: [2, 3, "Dark malt fills out a medium to medium-full body."],
      finish: [1, 3, "The finish can lean dry or leave some caramel sweetness."],
      hopAroma: [0, 3, "Hop aroma can be quiet or clearly resinous, earthy, or floral."],
      roast: [2, 3, "Chocolate and a little coffee can carry the roast."],
    },
  },
  {
    code: "20C",
    name: "Imperial Stout",
    source: "https://www.bjcp.org/style/2021/20/20C/imperial-stout/",
    og: [1.075, 1.115],
    fg: [1.018, 1.03],
    ibu: [50, 90],
    srm: [[30, 40]],
    abv: [[8, 12]],
    words: ["roast", "coffee", "chocolate", "dark fruit", "caramel"],
    bars: {
      bitterness: [2, 4, "Roast can add bite while the rich malt softens the hops."],
      body: [4, 4, "The body is full and can feel velvety or chewy."],
      finish: [1, 4, "The finish can dry out or leave sweetness alongside the roast."],
      hopAroma: [0, 3, "Hop aroma can stay in the background or rise above the dark malt."],
      roast: [2, 4, "Dark chocolate and coffee can build to an intense roast."],
    },
  },
  {
    code: "21A",
    name: "American IPA",
    source: "https://www.bjcp.org/style/2021/21/21A/american-ipa/",
    og: [1.056, 1.07],
    fg: [1.008, 1.014],
    ibu: [40, 70],
    srm: [[6, 14]],
    abv: [[5.5, 7.5]],
    words: ["citrus", "pine", "tropical fruit", "stone fruit", "floral"],
    bars: {
      bitterness: [3, 4, "Hop bitterness leads and stays through the aftertaste."],
      body: [1, 2, "The body stays fairly light under the strong hops."],
      finish: [1, 2, "A dry finish leaves the hops in focus."],
      hopAroma: [3, 4, "Citrus, pine, or fruit can fill the aroma."],
    },
  },
  {
    code: "21C",
    name: "Hazy IPA",
    aliases: ["New England IPA", "Hazy IPA (New England / NEIPA)"],
    source: "https://www.bjcp.org/style/2021/21/21C/hazy-ipa/",
    og: [1.06, 1.085],
    fg: [1.01, 1.015],
    ibu: [25, 60],
    srm: [[3, 7]],
    abv: [[6, 9]],
    words: ["tropical fruit", "stone fruit", "citrus", "bready"],
    bars: {
      bitterness: [
        1,
        3,
        "A soft palate can make the bitterness seem gentler than the IBU suggests.",
      ],
      body: [2, 3, "The body feels soft and sometimes silky."],
      finish: [2, 3, "Ripe hop fruit can leave a soft, slightly sweet impression."],
      hopAroma: [3, 4, "Ripe fruit from the hops dominates the aroma."],
    },
  },
  {
    code: "24A",
    name: "Witbier",
    source: "https://www.bjcp.org/style/2021/24/24A/witbier/",
    og: [1.044, 1.052],
    fg: [1.008, 1.012],
    ibu: [8, 20],
    srm: [[2, 4]],
    abv: [[4.5, 5.5]],
    words: ["citrus", "spicy", "herbal", "bready", "honey"],
    bars: {
      bitterness: [0, 1, "A small hop edge leaves space for citrus and spice."],
      body: [1, 2, "Wheat brings a little creaminess under lively carbonation."],
      finish: [1, 1, "Orange and spice carry into a crisp, dry finish."],
      hopAroma: [0, 1, "Any hop aroma stays behind the citrus and coriander."],
    },
  },
  {
    code: "25B",
    name: "Saison",
    source: "https://www.bjcp.org/style/2021/25/25B/saison/",
    // Gravity is for standard strength. Color is pale or dark. ABV is table, standard, or super.
    og: [1.048, 1.065],
    fg: [1.002, 1.008],
    ibu: [20, 35],
    srm: [
      [5, 14],
      [15, 22],
    ],
    abv: [
      [3.5, 5],
      [5, 7],
      [7, 9.5],
    ],
    words: ["spicy", "citrus", "stone fruit", "floral", "earthy"],
    bars: {
      bitterness: [2, 3, "A very dry finish can make the hop bite seem firmer."],
      body: [1, 2, "Carbonation lifts a light body, and stronger versions can feel rounder."],
      finish: [0, 1, "It finishes very dry, often leaving a spicy edge."],
      hopAroma: [1, 2, "Earthy or floral hops share the aroma with fruity, spicy yeast."],
      tartness: [0, 2, "Some versions have a light or moderate tang."],
    },
  },
  {
    code: "26D",
    name: "Belgian Dark Strong Ale",
    source: "https://www.bjcp.org/style/2021/26/26D/belgian-dark-strong-ale/",
    og: [1.075, 1.11],
    fg: [1.01, 1.024],
    ibu: [20, 35],
    srm: [[12, 22]],
    abv: [[8, 12]],
    words: ["dark fruit", "caramel", "bready", "toasty", "spicy"],
    bars: {
      bitterness: [1, 2, "Bitterness supports the malt and dark fruit."],
      body: [1, 3, "The body varies, with a smooth medium weight most common."],
      finish: [1, 3, "Dark fruit can linger through a dry or slightly sweet finish."],
      hopAroma: [0, 1, "A little floral or herbal hop aroma can peek through."],
    },
  },
];

function foldName(name: string) {
  return name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

const stylesByName = new Map<string, BeerStyle>();
for (const style of BEER_STYLES) {
  for (const name of [style.name, ...(style.aliases ?? [])]) {
    const key = foldName(name);
    if (stylesByName.has(key)) throw new Error("Duplicate tasting style name: " + name);
    stylesByName.set(key, style);
  }
}

export function matchStyle(name: string | null) {
  return name ? stylesByName.get(foldName(name)) : undefined;
}

export function styleByCode(code: string | null) {
  return code ? BEER_STYLES.find((style) => style.code === code) : undefined;
}

const absent = {
  roast: [0, 0, "Roast is absent in the usual profile."],
  tartness: [0, 0, "Tartness is absent in the usual profile."],
} as const;

export function styleBar(style: BeerStyle, axis: TastingAxis): StyleBar {
  if (axis === "roast" || axis === "tartness") return style.bars[axis] ?? absent[axis];
  return style.bars[axis];
}

export function styleNumber(value: number) {
  return Number(value.toFixed(1));
}

export function styleRangeLine(
  style: BeerStyle,
  facts: { readonly abv: number | null; readonly ibu: number | null; readonly srm: number | null },
  showBitterness = true,
) {
  const measures = [
    {
      value: facts.abv,
      ranges: style.abv,
      unit: "% ABV",
      low: "Weaker",
      high: "Stronger",
      gap: "Strength",
    },
    {
      value: facts.ibu,
      ranges: [style.ibu],
      unit: " IBU",
      low: "Less bitter",
      high: "More bitter",
      gap: "Bitterness",
    },
    {
      value: facts.srm,
      ranges: style.srm,
      unit: " SRM",
      low: "Lighter",
      high: "Darker",
      gap: "Color",
    },
  ];
  const outside: string[] = [];
  let known = 0;
  const compared = showBitterness ? measures : measures.filter(({ gap }) => gap !== "Bitterness");
  for (const measure of compared) {
    if (measure.value === null || !Number.isFinite(measure.value)) continue;
    known++;
    const value = styleNumber(measure.value);
    if (measure.ranges.some(([min, max]) => min <= value && value <= max)) continue;
    const ranges = measure.ranges.map(([min, max]) => min + "–" + max).join(" or ") + measure.unit;
    if (value < measure.ranges[0]![0])
      outside.push(measure.low + " than usual for the style (" + ranges + ").");
    else if (value > measure.ranges.at(-1)![1])
      outside.push(measure.high + " than usual for the style (" + ranges + ").");
    else outside.push(measure.gap + " falls between the usual ranges (" + ranges + ").");
  }
  if (outside.length) return outside.join(" ");
  if (known !== compared.length) return null;
  return showBitterness
    ? "Strength, bitterness and color are all usual for the style."
    : "Strength and color are usual for the style.";
}
