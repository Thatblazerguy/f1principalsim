// Drivers tied to an F1 team outside its two race seats: academy juniors,
// reserve/test drivers, and works or partner drivers in F2, F3, WEC and IndyCar.
//
// Ties and series results reflect the end of the 2026 season (researched
// December 2026). parentTeam uses the game's team names (data/teams.js).
//
// link:
//   academy  member of the team's junior programme
//   reserve  reserve, test, third or development driver for the F1 team
//   works    factory driver for the team's own brand in another series
//   partner  works driver for the team's engine/technical partner, or a
//            sister team under the same owner
//
// Drivers already defined in data/drivers.js keep their ratings there; this
// file only adds their affiliation. New drivers get the ratings below.

export const SERIES_LABELS = {
  F1: "F1",
  F2: "F2",
  F3: "F3",
  WEC: "WEC Hypercar",
  INDYCAR: "IndyCar",
};

const COUNTRY = {
  AU: "Australia", BE: "Belgium", BG: "Bulgaria", BR: "Brazil", CH: "Switzerland", CN: "China", DK: "Denmark",
  EE: "Estonia", ES: "Spain", FI: "Finland", FR: "France", GB: "United Kingdom", IN: "India", IT: "Italy",
  JP: "Japan", MX: "Mexico", NL: "Netherlands", NZ: "New Zealand", SE: "Sweden", US: "United States", IE: "Ireland",
};

// [name, country, age in 2026, series, seriesTeam, parentTeam, link, note, ratings]
// ratings: [pace, quali, racecraft, consistency, market, salary] or null to keep data/drivers.js values
const RAW = [
  // McLaren
  ["Leo Fornaroli", "IT", 22, "F1", "McLaren (reserve)", "McLaren", "reserve", "McLaren reserve; 2024 F3 and 2025 F2 champion.", null],
  ["Pato O'Ward", "MX", 27, "INDYCAR", "Arrow McLaren", "McLaren", "reserve", "Arrow McLaren IndyCar lead driver and McLaren F1 test driver; 4th in 2026 with 3 wins.", [86, 85, 88, 84, 82, 10]],
  ["Christian Lundgaard", "DK", 25, "INDYCAR", "Arrow McLaren", "McLaren", "works", "Arrow McLaren IndyCar driver; 3rd in 2026 with 2 wins.", [85, 86, 85, 85, 76, 7]],
  ["Nolan Siegel", "US", 22, "INDYCAR", "Arrow McLaren", "McLaren", "works", "Arrow McLaren IndyCar driver; 20th in 2026.", [79, 79, 78, 76, 64, 4]],

  // Ferrari
  ["Antonio Giovinazzi", "IT", 33, "WEC", "Ferrari AF Corse #51", "Ferrari", "reserve", "Ferrari F1 reserve and Hypercar works driver; 2025 WEC champion.", null],
  ["Antonio Fuoco", "IT", 30, "WEC", "Ferrari AF Corse #50", "Ferrari", "works", "Ferrari Hypercar works driver; Le Mans winner 2024 and 2025.", [84, 85, 82, 84, 70, 6]],
  ["Nicklas Nielsen", "DK", 29, "WEC", "Ferrari AF Corse #50", "Ferrari", "works", "Ferrari Hypercar works driver; Le Mans winner 2024 and 2025.", [82, 81, 83, 85, 67, 5]],
  ["Alessandro Pier Guidi", "IT", 42, "WEC", "Ferrari AF Corse #51", "Ferrari", "works", "Ferrari Hypercar works driver; 2023 Le Mans winner, 2025 WEC champion.", [80, 79, 85, 88, 66, 5]],
  ["James Calado", "GB", 37, "WEC", "Ferrari AF Corse #51", "Ferrari", "works", "Ferrari Hypercar works driver; 2023 Le Mans winner, 2025 WEC champion.", [81, 80, 84, 87, 66, 5]],
  ["Dino Beganovic", "SE", 22, "F2", "DAMS", "Ferrari", "academy", "Ferrari Driver Academy; 6th in 2026 F2.", null],
  ["Rafael Camara", "BR", 21, "F2", "Invicta", "Ferrari", "academy", "Ferrari Driver Academy; 2025 F3 champion, 3rd in 2026 F2, four F1 starts for Haas.", null],
  ["Tuukka Taponen", "FI", 20, "F3", "MP Motorsport", "Ferrari", "academy", "Ferrari Driver Academy; 3rd in 2026 F3.", [82, 83, 80, 78, 70, 4]],

  // Mercedes
  ["Frederik Vesti", "DK", 24, "F1", "Mercedes (reserve)", "Mercedes", "reserve", "Mercedes reserve and third driver; 2023 F2 runner-up.", [83, 84, 82, 82, 70, 5]],
  ["Doriane Pin", "FR", 22, "F1", "Mercedes (development)", "Mercedes", "reserve", "Mercedes development driver; 2025 F1 Academy champion.", [76, 76, 75, 77, 72, 3]],

  // Red Bull Racing
  ["Yuki Tsunoda", "JP", 26, "F1", "Red Bull (reserve)", "Red Bull Racing", "reserve", "Red Bull and Racing Bulls reserve; three 2026 starts covering for Lawson.", null],
  ["Ernesto Rivera", "MX", 20, "F3", "Campos", "Red Bull Racing", "academy", "Red Bull Junior Team; 7th in 2026 F3. Age approximate.", [78, 78, 77, 75, 62, 2]],
  ["Mattia Colnaghi", "IT", 19, "F3", "MP Motorsport", "Red Bull Racing", "academy", "Red Bull Junior Team; 13th in 2026 F3. Age approximate.", [77, 78, 75, 73, 60, 2]],

  // Racing Bulls
  ["Nikola Tsolov", "BG", 20, "F2", "Campos", "Racing Bulls", "academy", "Red Bull Junior Team; 2026 F2 runner-up, Red Bull family reserve from 2027.", null],
  ["Ayumu Iwasa", "JP", 25, "F1", "Racing Bulls (reserve)", "Racing Bulls", "reserve", "Racing Bulls reserve; 2025 Super Formula champion.", [84, 85, 82, 83, 72, 5]],

  // Williams
  ["Luke Browning", "GB", 24, "F1", "Williams (reserve)", "Williams", "reserve", "Williams reserve and academy graduate; F2 race winner.", [82, 83, 81, 81, 68, 4]],
  ["Victor Martins", "FR", 25, "WEC", "Alpine Endurance #36", "Williams", "reserve", "Williams test and development driver; 2022 F3 champion.", [83, 84, 82, 81, 70, 4]],
  ["Alessandro Giusti", "FR", 20, "F3", "MP Motorsport", "Williams", "academy", "Williams Racing Driver Academy; 15th in 2026 F3. Age approximate.", [77, 77, 76, 75, 60, 2]],

  // Aston Martin
  ["Jak Crawford", "US", 21, "F1", "Aston Martin (reserve)", "Aston Martin", "reserve", "Aston Martin reserve; 2025 F2 runner-up.", null],
  ["Stoffel Vandoorne", "BE", 34, "F1", "Aston Martin (reserve)", "Aston Martin", "reserve", "Aston Martin reserve; 2015 GP2 and Formula E champion.", [84, 85, 84, 85, 72, 6]],
  ["Mari Boya", "ES", 21, "F2", "Prema", "Aston Martin", "academy", "Aston Martin young driver; 20th in 2026 F2. Age approximate.", [79, 80, 78, 76, 62, 3]],
  ["Tom Gamble", "GB", 25, "WEC", "Aston Martin THOR #007", "Aston Martin", "works", "Aston Martin Valkyrie Hypercar works driver.", [80, 80, 80, 81, 62, 3]],
  ["Harry Tincknell", "GB", 35, "WEC", "Aston Martin THOR #007", "Aston Martin", "works", "Aston Martin Valkyrie Hypercar works driver.", [79, 78, 82, 85, 60, 3]],
  ["Alex Riberas", "ES", 32, "WEC", "Aston Martin THOR #009", "Aston Martin", "works", "Aston Martin Valkyrie Hypercar works driver.", [79, 79, 81, 83, 60, 3]],

  // Cadillac
  ["Colton Herta", "US", 26, "F2", "Hitech", "Cadillac", "reserve", "Cadillac test driver; nine-time IndyCar winner, raced F2 in 2026.", null],
  ["Zhou Guanyu", "CN", 27, "F1", "Cadillac (reserve)", "Cadillac", "reserve", "Cadillac reserve; 68 F1 starts.", null],
  ["Earl Bamber", "NZ", 36, "WEC", "Cadillac Hertz Team Jota #38", "Cadillac", "works", "Cadillac Hypercar works driver; 2x Le Mans winner, won 2026 6H Monza.", [81, 80, 84, 86, 64, 4]],
  ["Sebastien Bourdais", "FR", 47, "WEC", "Cadillac Hertz Team Jota #38", "Cadillac", "works", "Cadillac Hypercar works driver; 4x Champ Car champion, 27 F1 starts.", [80, 80, 87, 88, 66, 4]],
  ["Jack Aitken", "GB", 31, "WEC", "Cadillac Hertz Team Jota #38", "Cadillac", "works", "Cadillac Hypercar works driver; won 2026 6H Monza.", [81, 81, 82, 82, 62, 3]],
  ["Alex Lynn", "GB", 33, "WEC", "Cadillac Hertz Team Jota #12", "Cadillac", "works", "Cadillac Hypercar works driver; 2014 GP3 champion.", [81, 82, 81, 82, 62, 3]],
  ["Kyle Kirkwood", "US", 28, "INDYCAR", "Andretti Global", "Cadillac", "partner", "Andretti Global (sister company under TWG); 2026 IndyCar runner-up.", [85, 85, 86, 84, 76, 8]],
  ["Marcus Ericsson", "SE", 36, "INDYCAR", "Andretti Global", "Cadillac", "partner", "Andretti Global (sister company under TWG); 2022 Indy 500 winner, 97 F1 starts.", [82, 80, 85, 84, 72, 6]],

  // Audi
  ["Freddie Slater", "GB", 18, "F3", "Trident", "Audi", "academy", "Audi junior; 2026 F3 runner-up, 2025 FRECA champion.", [83, 84, 80, 77, 74, 3]],
  ["Ralph Boschung", "CH", 29, "F1", "Audi (development)", "Audi", "reserve", "Audi development driver; F2 race winner.", [79, 79, 80, 80, 60, 3]],

  // Alpine
  ["Alex Dunne", "IE", 21, "F2", "Rodin", "Alpine", "academy", "Alpine Academy; 2026 F2 champion.", null],
  ["Gabriele Mini", "IT", 21, "F2", "MP Motorsport", "Alpine", "academy", "Alpine Academy; 4th in 2026 F2.", null],
  ["Kush Maini", "IN", 26, "F2", "ART", "Alpine", "reserve", "Alpine test and reserve driver; F2 race winner.", [81, 82, 80, 79, 66, 4]],
  ["Paul Aron", "EE", 22, "F1", "Alpine (reserve)", "Alpine", "reserve", "Alpine reserve; 2024 F3 runner-up, F2 race winner.", [83, 83, 81, 81, 70, 4]],
  ["Nicola Lacorte", "IT", 20, "F3", "DAMS", "Alpine", "academy", "Alpine Academy; 19th in 2026 F3. Age approximate.", [76, 77, 75, 73, 58, 2]],

  // Haas (Toyota technical partnership)
  ["Jack Doohan", "AU", 23, "F1", "Haas (reserve)", "Haas", "reserve", "Haas reserve; 6 F1 starts with Alpine.", null],
  ["Ryo Hirakawa", "JP", 32, "WEC", "Toyota Racing #8", "Haas", "reserve", "Haas reserve and Toyota works driver; 2026 WEC champion, one F1 start in Mexico.", [84, 84, 84, 86, 72, 5]],
  ["Ritomo Miyata", "JP", 27, "F2", "Hitech TGR", "Haas", "partner", "Toyota-backed; 11th in 2026 F2, 2023 Super Formula champion.", null],
  ["Sebastien Buemi", "CH", 38, "WEC", "Toyota Racing #8", "Haas", "partner", "Toyota works driver; 2026 WEC champion, 4x Le Mans winner, 55 F1 starts.", [83, 82, 87, 89, 72, 5]],
  ["Brendon Hartley", "NZ", 37, "WEC", "Toyota Racing #8", "Haas", "partner", "Toyota works driver; 2026 WEC champion, 3x Le Mans winner.", [83, 82, 86, 87, 70, 5]],
  ["Kamui Kobayashi", "JP", 40, "WEC", "Toyota Racing #7", "Haas", "partner", "Toyota works driver and team principal; won the 2026 Le Mans 24 Hours.", [82, 83, 85, 85, 72, 4]],
  ["Nyck de Vries", "NL", 31, "WEC", "Toyota Racing #7", "Haas", "partner", "Toyota works driver; won the 2026 Le Mans 24 Hours, 2019 F2 champion.", null],
];

export const AFFILIATED_DRIVERS = RAW.map(([name, countryCode, age, series, seriesTeam, parentTeam, link, note, ratings]) => ({
  name,
  countryCode,
  nationality: COUNTRY[countryCode] ?? null,
  age,
  series,
  seriesTeam,
  parentTeam,
  link,
  note,
  ratings: ratings
    ? { pace: ratings[0], quali: ratings[1], racecraft: ratings[2], consistency: ratings[3], market: ratings[4], salary: ratings[5] }
    : null,
}));

const BY_NAME = new Map(AFFILIATED_DRIVERS.map((d) => [d.name, d]));

export const affiliationOf = (name) => BY_NAME.get(name) ?? null;
export const affiliatesOf = (teamName) => AFFILIATED_DRIVERS.filter((d) => d.parentTeam === teamName);

