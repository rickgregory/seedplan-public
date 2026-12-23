/** Garden groupings for the inventory's Plant type column. */
export const PLANT_TYPES = [
  "Brassicas", "Greens", "Roots", "Alliums", "Squash (summer)", "Squash (winter)", "Cucumbers & melons",
  "Nightshades", "Legumes", "Herbs", "Flowers", "Fruit", "Other",
  "Corn", "Potatoes & tubers", "Perennial vegetables", "Cover crops",
] as const;
/** Types for planning only: common in maritime PNW gardens but with no seed packets in the inventory. */
export const PLANNING_ONLY_TYPES: readonly PlantType[] = ["Corn", "Potatoes & tubers", "Perennial vegetables", "Cover crops"];
export const plantTypeLabel = (t: string) => (PLANNING_ONLY_TYPES as readonly string[]).includes(t) ? `${t} (planning only, none in inventory)` : t;
export type PlantType = (typeof PLANT_TYPES)[number];

const RULES: [RegExp, PlantType][] = [
  [/winter squash|squash \(winter\)|pumpkin|butternut|acorn|delicata|kabocha/i, "Squash (winter)"],
  [/sweet potato|jerusalem artichoke|sunchoke|potato/i, "Potatoes & tubers"],
  [/clover|winter rye|rye\b|vetch|buckwheat|phacelia|cover crop|green manure/i, "Cover crops"],
  [/squash|zucchini|courgette|pattypan/i, "Squash (summer)"],
  [/cucumber|melon|cantaloupe|watermelon/i, "Cucumbers & melons"],
  [/broccoli|cabbage|kale|cauliflower|brussels|kohlrabi|collard|bok choy|pak choi|tatsoi|mizuna|mustard|arugula|rapini|komatsuna|choi sum/i, "Brassicas"],
  [/lettuce|spinach|chard|miner|claytonia|endive|escarole|radicchio|orache|corn salad|mache|purslane|chicory|stridolo/i, "Greens"],
  [/radish|carrot|beet|turnip|parsnip|rutabaga|celeriac/i, "Roots"],
  [/onion|shallot|leek|garlic|chive/i, "Alliums"],
  [/tomato|pepper|eggplant|tomatillo|ground ?cherry/i, "Nightshades"],
  [/sweet pea/i, "Flowers"],
  [/fava|bean|pea\b|peas\b|lentil|edamame|soybean/i, "Legumes"],
  [/basil|mint|perilla|shiso|cilantro|parsley|dill|thyme|sage|oregano|rosemary|fennel|lavender|chamomile|borage|lemon balm|savory|tulsi/i, "Herbs"],
  [/asparagus|rhubarb|artichoke|horseradish|sea ?kale/i, "Perennial vegetables"],
  [/sweet corn|popcorn|\bcorn\b|maize/i, "Corn"],
  [/flower|zinnia|marigold|nasturtium|sunflower|cosmos|calendula|poppy|sweet pea|snapdragon|dahlia|bachelor|clarkia/i, "Flowers"],
  [/strawberry|raspberry|blueberry/i, "Fruit"],
];

/** Best guess at a plant's type from its name, used to fill in or migrate inventory rows. */
export function guessPlantType(plant: string): PlantType {
  for (const [re, t] of RULES) if (re.test(plant)) return t;
  return "Other";
}
