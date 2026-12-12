/*
 * Countries a scout can be sent to.
 *
 * Each country belongs to one scouting area (academyEngine SCOUT_REGIONS) and
 * borrows a name pool from game/academy.js REGIONS. `depth` is how strong the
 * national junior scene is (1 = thin, 2 = established, 3 = deep): deeper
 * scenes turn up more drivers and better ones, thinner scenes take longer to
 * search and are a gamble.
 */

/** [code, name, demonym, area, pool, depth] */
const ROWS = [
  // Europe
  ["GB", "United Kingdom", "British", "europe", "europe", 3],
  ["FR", "France", "French", "europe", "europe", 3],
  ["DE", "Germany", "German", "europe", "europe", 3],
  ["IT", "Italy", "Italian", "europe", "europe", 3],
  ["ES", "Spain", "Spanish", "europe", "europe", 3],
  ["NL", "Netherlands", "Dutch", "europe", "europe", 3],
  ["BE", "Belgium", "Belgian", "europe", "europe", 2],
  ["FI", "Finland", "Finnish", "europe", "europe", 2],
  ["SE", "Sweden", "Swedish", "europe", "europe", 2],
  ["DK", "Denmark", "Danish", "europe", "europe", 2],
  ["NO", "Norway", "Norwegian", "europe", "europe", 2],
  ["AT", "Austria", "Austrian", "europe", "europe", 2],
  ["CH", "Switzerland", "Swiss", "europe", "europe", 2],
  ["PL", "Poland", "Polish", "europe", "europe", 2],
  ["CZ", "Czechia", "Czech", "europe", "europe", 2],
  ["PT", "Portugal", "Portuguese", "europe", "europe", 2],
  ["IE", "Ireland", "Irish", "europe", "europe", 2],
  ["EE", "Estonia", "Estonian", "europe", "europe", 2],
  ["MC", "Monaco", "Monegasque", "europe", "europe", 2],
  ["HU", "Hungary", "Hungarian", "europe", "europe", 1],
  ["RO", "Romania", "Romanian", "europe", "europe", 1],
  ["BG", "Bulgaria", "Bulgarian", "europe", "europe", 1],
  ["GR", "Greece", "Greek", "europe", "europe", 1],
  ["HR", "Croatia", "Croatian", "europe", "europe", 1],
  ["SI", "Slovenia", "Slovenian", "europe", "europe", 1],
  ["SK", "Slovakia", "Slovak", "europe", "europe", 1],
  ["LT", "Lithuania", "Lithuanian", "europe", "europe", 1],
  ["LV", "Latvia", "Latvian", "europe", "europe", 1],
  ["UA", "Ukraine", "Ukrainian", "europe", "europe", 1],
  ["RS", "Serbia", "Serbian", "europe", "europe", 1],
  ["LU", "Luxembourg", "Luxembourgish", "europe", "europe", 1],
  ["IS", "Iceland", "Icelandic", "europe", "europe", 1],
  ["TR", "Turkey", "Turkish", "europe", "africa", 1],

  // Americas
  ["US", "United States", "American", "americas", "northAmerica", 3],
  ["CA", "Canada", "Canadian", "americas", "northAmerica", 2],
  ["MX", "Mexico", "Mexican", "americas", "southAmerica", 2],
  ["BR", "Brazil", "Brazilian", "americas", "southAmerica", 3],
  ["AR", "Argentina", "Argentine", "americas", "southAmerica", 2],
  ["CO", "Colombia", "Colombian", "americas", "southAmerica", 2],
  ["CL", "Chile", "Chilean", "americas", "southAmerica", 1],
  ["UY", "Uruguay", "Uruguayan", "americas", "southAmerica", 1],
  ["VE", "Venezuela", "Venezuelan", "americas", "southAmerica", 1],
  ["PE", "Peru", "Peruvian", "americas", "southAmerica", 1],
  ["EC", "Ecuador", "Ecuadorian", "americas", "southAmerica", 1],
  ["PY", "Paraguay", "Paraguayan", "americas", "southAmerica", 1],
  ["CR", "Costa Rica", "Costa Rican", "americas", "southAmerica", 1],
  ["GT", "Guatemala", "Guatemalan", "americas", "southAmerica", 1],
  ["PR", "Puerto Rico", "Puerto Rican", "americas", "southAmerica", 1],
  ["JM", "Jamaica", "Jamaican", "americas", "northAmerica", 1],

  // Asia-Pacific
  ["JP", "Japan", "Japanese", "asiaPacific", "asia", 3],
  ["CN", "China", "Chinese", "asiaPacific", "asia", 2],
  ["KR", "South Korea", "South Korean", "asiaPacific", "asia", 1],
  ["IN", "India", "Indian", "asiaPacific", "asia", 2],
  ["TH", "Thailand", "Thai", "asiaPacific", "asia", 2],
  ["SG", "Singapore", "Singaporean", "asiaPacific", "asia", 1],
  ["MY", "Malaysia", "Malaysian", "asiaPacific", "asia", 2],
  ["ID", "Indonesia", "Indonesian", "asiaPacific", "asia", 1],
  ["PH", "Philippines", "Filipino", "asiaPacific", "asia", 1],
  ["VN", "Vietnam", "Vietnamese", "asiaPacific", "asia", 1],
  ["TW", "Taiwan", "Taiwanese", "asiaPacific", "asia", 1],
  ["HK", "Hong Kong", "Hongkonger", "asiaPacific", "asia", 1],
  ["KZ", "Kazakhstan", "Kazakh", "asiaPacific", "asia", 1],
  ["AU", "Australia", "Australian", "asiaPacific", "oceania", 3],
  ["NZ", "New Zealand", "New Zealander", "asiaPacific", "oceania", 2],

  // Africa and the Middle East
  ["ZA", "South Africa", "South African", "africaMiddleEast", "africa", 2],
  ["NG", "Nigeria", "Nigerian", "africaMiddleEast", "africa", 1],
  ["KE", "Kenya", "Kenyan", "africaMiddleEast", "africa", 1],
  ["MA", "Morocco", "Moroccan", "africaMiddleEast", "africa", 1],
  ["EG", "Egypt", "Egyptian", "africaMiddleEast", "africa", 1],
  ["DZ", "Algeria", "Algerian", "africaMiddleEast", "africa", 1],
  ["TN", "Tunisia", "Tunisian", "africaMiddleEast", "africa", 1],
  ["GH", "Ghana", "Ghanaian", "africaMiddleEast", "africa", 1],
  ["ZW", "Zimbabwe", "Zimbabwean", "africaMiddleEast", "africa", 1],
  ["AE", "United Arab Emirates", "Emirati", "africaMiddleEast", "africa", 2],
  ["SA", "Saudi Arabia", "Saudi", "africaMiddleEast", "africa", 1],
  ["QA", "Qatar", "Qatari", "africaMiddleEast", "africa", 1],
  ["BH", "Bahrain", "Bahraini", "africaMiddleEast", "africa", 1],
  ["KW", "Kuwait", "Kuwaiti", "africaMiddleEast", "africa", 1],
  ["OM", "Oman", "Omani", "africaMiddleEast", "africa", 1],
  ["JO", "Jordan", "Jordanian", "africaMiddleEast", "africa", 1],
  ["LB", "Lebanon", "Lebanese", "africaMiddleEast", "africa", 1],
  ["IL", "Israel", "Israeli", "africaMiddleEast", "europe", 1],
];

export const SCOUT_COUNTRIES = Object.fromEntries(
  ROWS.map(([code, name, demonym, area, pool, depth]) => [code, { code, name, demonym, area, pool, depth }]),
);

export const DEPTH_LABELS = { 1: "Emerging scene", 2: "Established scene", 3: "Deep talent pool" };

/** Countries in one scouting area, deepest scenes first then alphabetical. */
export function countriesInArea(area) {
  return Object.values(SCOUT_COUNTRIES)
    .filter((c) => c.area === area)
    .sort((a, b) => b.depth - a.depth || a.name.localeCompare(b.name));
}

/** Demonym → ISO code, for flags. */
export const DEMONYM_CODES = Object.fromEntries(ROWS.map(([code, , demonym]) => [demonym, code]));

/** Emoji flag for a two-letter code. */
export function flagOf(code) {
  return /^[A-Z]{2}$/.test(code || "") ? String.fromCodePoint(...[...code].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65)) : "";
}
