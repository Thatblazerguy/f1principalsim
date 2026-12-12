/**
 * Headshots for drivers with no official formula1.com headshot
 * (STATIC_HEADSHOTS in data/drivers.js): juniors, reserves, WEC and IndyCar.
 *
 * Two sources, both pinned to one commit so upstream renames cannot break links:
 *  - CUTOUT_HEADSHOT_FILES: transparent F2 / F1 Academy / F1 cutouts from
 *    github.com/MatthewDelong/F1-Telemetry (public/images/). Preferred.
 *  - FALLBACK_HEADSHOT_FILES: ordinary portrait photos (mostly Wikimedia) from
 *    github.com/Motorsport-DB/drivers (picture/), for everyone else.
 * Neither repo carries a license: personal use only.
 *
 * The desktop app caches them as transparent PNGs in
 * assets/offline/headshots-alt/ via scripts/desktop/fetch-offline-assets.mjs,
 * which cuts the subject out of the plain photos with macOS Vision.
 */

const F1_TELEMETRY_COMMIT = "e91d92b7b4f42e3252ce41c4290f940a30dbbd28";
const MOTORSPORT_DB_COMMIT = "b6059caaf8bba02626360dc6bae28b4ab855edfb";

/** Game driver name -> transparent cutout in MatthewDelong/F1-Telemetry/public/images/. */
export const CUTOUT_HEADSHOT_FILES = {
  "Alex Dunne": "2026/F2/DUN.png",
  "Arvid Lindblad": "2026/drivers/LIN.png",
  "Colton Herta": "2026/F2/HER.png",
  "Dino Beganovic": "2026/F2/BEG.png",
  "Doriane Pin": "2025/F1A/PIN.png",
  "Freddie Slater": "2026/F2/SLA.png",
  "Gabriele Mini": "2026/F2/MIN.png",
  "Jak Crawford": "2025/F2/CRA.png",
  "Kush Maini": "2026/F2/MAI.png",
  "Leo Fornaroli": "2025/F2/FOR.png",
  "Luke Browning": "2025/F2/BRO.png",
  "Mari Boya": "2026/F2/BOY.png",
  "Nicola Lacorte": "2026/F2/LAC.png",
  "Nikola Tsolov": "2026/F2/TSO.png",
  "Rafael Camara": "2026/drivers/CAM.png",
  "Ritomo Miyata": "2026/F2/MIY.png",
  "Ryo Hirakawa": "2026/drivers/HIR.png",
  "Sebastian Montoya": "2026/F2/MON.png",
  "Tuukka Taponen": "2026/F2/TAP.png",
};

/** Game driver name -> file name in Motorsport-DB/drivers/picture/ (used when there is no cutout). */
export const FALLBACK_HEADSHOT_FILES = {
  "Alessandro Giusti": "Alessandro_Giusti.jpg",
  "Alessandro Pier Guidi": "Alessandro_Pier Guidi.jpg",
  "Alex Dunne": "Alex_Dunne.jpg",
  "Alex Lynn": "Alex_Lynn.jpg",
  "Alex Riberas": "Alex_Riberas.jpg",
  "Antonio Fuoco": "Antonio_Fuoco.jpg",
  "Arvid Lindblad": "Arvid_Lindblad.jpg",
  "Ayumu Iwasa": "Ayumu_Iwasa.jpg",
  "Christian Lundgaard": "Christian_Lundgaard.jpg",
  "Colton Herta": "Colton_Herta.jpg",
  "Dino Beganovic": "Dino_Beganovic.png",
  "Doriane Pin": "Doriane_Pin.png",
  "Earl Bamber": "Earl_Bamber.jpg",
  "Ernesto Rivera": "Ernesto_Rivera.jpg",
  "Freddie Slater": "Freddie_Slater.jpg",
  "Frederik Vesti": "Frederik_Vesti.jpg",
  "Gabriele Mini": "Gabriele_Minì.jpg",
  "Harry Tincknell": "Harry_Tincknell.jpg",
  "Jak Crawford": "Jak_Crawford.png",
  "James Calado": "James_Calado.jpg",
  "Kamui Kobayashi": "Kamui_Kobayashi.jpg",
  "Kush Maini": "Kush_Maini.jpg",
  "Kyle Kirkwood": "Kyle_Kirkwood.jpg",
  "Leo Fornaroli": "Leonardo_Fornaroli.jpg",
  "Luke Browning": "Luke_Browning.jpg",
  "Mari Boya": "Mari_Boya.jpg",
  "Nicklas Nielsen": "Nicklas_Nielsen.jpg",
  "Nicola Lacorte": "Nicola_Lacorte.jpg",
  "Nikola Tsolov": "Nikola_Tsolov.jpg",
  "Nolan Siegel": "Nolan_Siegel.jpg",
  "Pato O'Ward": "Pato_O'Ward.jpg",
  "Paul Aron": "Paul_Aron.jpg",
  "Rafael Camara": "Rafael_Câmara.jpg",
  "Ralph Boschung": "Ralph_Boschung.jpg",
  "Ritomo Miyata": "Ritomo_Miyata.jpg",
  "Ryo Hirakawa": "Ryo_Hirakawa.jpg",
  "Sebastian Montoya": "Sebastián_Montoya.jpg",
  "Sebastien Bourdais": "Sébastien_Bourdais.jpg",
  "Sebastien Buemi": "Sébastien_Buemi.jpg",
  "Theo Pourchaire": "Théo_Pourchaire.jpg",
  "Tom Gamble": "Tom_Gamble.jpg",
  "Tuukka Taponen": "Tuukka_Taponen.jpg",
  "Victor Martins": "Victor_Martins.jpg",
  "Zane Maloney": "Zane_Maloney.jpg",
};

const cutoutUrl = (file) =>
  `https://raw.githubusercontent.com/MatthewDelong/F1-Telemetry/${F1_TELEMETRY_COMMIT}/public/images/${file}`;
const photoUrl = (file) =>
  `https://raw.githubusercontent.com/Motorsport-DB/drivers/${MOTORSPORT_DB_COMMIT}/picture/${encodeURIComponent(file)}`;

/** Drivers that have a fallback headshot of either kind. */
export const FALLBACK_HEADSHOT_NAMES = [...new Set([...Object.keys(CUTOUT_HEADSHOT_FILES), ...Object.keys(FALLBACK_HEADSHOT_FILES)])];

/** Remote headshot for a game driver name: the cutout if there is one, else the plain photo, else null. */
export const fallbackHeadshotRemoteUrl = (name) =>
  CUTOUT_HEADSHOT_FILES[name] ? cutoutUrl(CUTOUT_HEADSHOT_FILES[name])
    : FALLBACK_HEADSHOT_FILES[name] ? photoUrl(FALLBACK_HEADSHOT_FILES[name])
    : null;

/** File-system-safe key for the offline copy, e.g. "nikola-tsolov". */
export const fallbackHeadshotKey = (name) =>
  String(name).normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
