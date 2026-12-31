/**
 * Country knowledge the autofill needs: which country a job or a person is in,
 * dial codes for split phone fields, and nationality phrasings.
 * Names come from Intl so only the ISO + dial code pairs live here.
 */
const DIAL =
  "AF93 AL355 DZ213 AD376 AO244 AG1268 AR54 AM374 AU61 AT43 AZ994 BS1242 BH973 BD880 BB1246 BY375 BE32 BZ501 BJ229 BT975 BO591 BA387 BW267 BR55 BN673 BG359 BF226 BI257 CV238 KH855 CM237 CA1 CF236 TD235 CL56 CN86 CO57 KM269 CG242 CD243 CR506 CI225 HR385 CU53 CY357 CZ420 DK45 DJ253 DM1767 DO1809 EC593 EG20 SV503 GQ240 ER291 EE372 SZ268 ET251 FJ679 FI358 FR33 GA241 GM220 GE995 DE49 GH233 GR30 GD1473 GT502 GN224 GW245 GY592 HT509 HN504 HK852 HU36 IS354 IN91 ID62 IR98 IQ964 IE353 IL972 IT39 JM1876 JP81 JO962 KZ7 KE254 KI686 KR82 KW965 KG996 LA856 LV371 LB961 LS266 LR231 LY218 LI423 LT370 LU352 MG261 MW265 MY60 MV960 ML223 MT356 MR222 MU230 MX52 MD373 MC377 MN976 ME382 MA212 MZ258 MM95 NA264 NP977 NL31 NZ64 NI505 NE227 NG234 MK389 NO47 OM968 PK92 PS970 PA507 PG675 PY595 PE51 PH63 PL48 PT351 PR1787 QA974 RO40 RU7 RW250 SA966 SN221 RS381 SC248 SL232 SG65 SK421 SI386 SO252 ZA27 SS211 ES34 LK94 SD249 SR597 SE46 CH41 SY963 TW886 TJ992 TZ255 TH66 TG228 TT1868 TN216 TR90 TM993 UG256 UA380 AE971 GB44 US1 UY598 UZ998 VE58 VN84 YE967 ZM260 ZW263";

const ALIASES: Record<string, string[]> = {
  US: ["united states of america", "united states", "usa", "america"],
  GB: ["united kingdom", "uk", "great britain", "britain", "england", "scotland", "wales", "northern ireland"],
  AE: ["united arab emirates", "uae"],
  CI: ["ivory coast", "cote d ivoire"],
  CD: ["democratic republic of the congo", "dr congo", "drc"],
  CG: ["republic of the congo"],
  CZ: ["czech republic", "czechia"],
  KR: ["south korea", "korea"],
  TR: ["turkey", "turkiye"],
  NL: ["the netherlands", "netherlands", "holland"],
  RU: ["russia", "russian federation"],
  TZ: ["tanzania"],
  VN: ["vietnam", "viet nam"],
  HK: ["hong kong"],
};

const DEMONYMS: Record<string, string> = {
  NG: "Nigerian", GH: "Ghanaian", KE: "Kenyan", ZA: "South African", EG: "Egyptian", ET: "Ethiopian", CM: "Cameroonian", UG: "Ugandan",
  TZ: "Tanzanian", RW: "Rwandan", SN: "Senegalese", BJ: "Beninese", TG: "Togolese", CI: "Ivorian", ZW: "Zimbabwean", ZM: "Zambian",
  MA: "Moroccan", TN: "Tunisian", DZ: "Algerian", LR: "Liberian", SL: "Sierra Leonean", GM: "Gambian", MW: "Malawian", BW: "Botswanan",
  US: "American", GB: "British", CA: "Canadian", AU: "Australian", NZ: "New Zealander", IE: "Irish", IN: "Indian", PK: "Pakistani",
  BD: "Bangladeshi", LK: "Sri Lankan", PH: "Filipino", ID: "Indonesian", MY: "Malaysian", SG: "Singaporean", CN: "Chinese", JP: "Japanese",
  KR: "South Korean", DE: "German", FR: "French", ES: "Spanish", IT: "Italian", PT: "Portuguese", NL: "Dutch", BE: "Belgian", SE: "Swedish",
  NO: "Norwegian", DK: "Danish", FI: "Finnish", PL: "Polish", UA: "Ukrainian", RU: "Russian", TR: "Turkish", GR: "Greek", RO: "Romanian",
  BR: "Brazilian", MX: "Mexican", AR: "Argentine", CO: "Colombian", CL: "Chilean", PE: "Peruvian", SA: "Saudi", AE: "Emirati", IL: "Israeli",
};

/** Big hiring cities, so "Lagos (hybrid)" or "New York" still resolves to a country. */
const CITIES: Record<string, string> = {
  lagos: "NG", abuja: "NG", "port harcourt": "NG", ibadan: "NG", kano: "NG", uyo: "NG", enugu: "NG", "benin city": "NG", kaduna: "NG", abeokuta: "NG", calabar: "NG", ilorin: "NG", jos: "NG", owerri: "NG", warri: "NG", asaba: "NG", lekki: "NG", ikeja: "NG",
  accra: "GH", kumasi: "GH", nairobi: "KE", mombasa: "KE", johannesburg: "ZA", "cape town": "ZA", durban: "ZA", pretoria: "ZA", cairo: "EG", kigali: "RW", kampala: "UG", "addis ababa": "ET", dakar: "SN", casablanca: "MA",
  london: "GB", manchester: "GB", birmingham: "GB", edinburgh: "GB", glasgow: "GB", dublin: "IE", berlin: "DE", munich: "DE", hamburg: "DE", frankfurt: "DE", paris: "FR", amsterdam: "NL", madrid: "ES", barcelona: "ES", lisbon: "PT", stockholm: "SE", copenhagen: "DK", oslo: "NO", helsinki: "FI", zurich: "CH", vienna: "AT", warsaw: "PL", milan: "IT",
  "new york": "US", "san francisco": "US", "los angeles": "US", seattle: "US", austin: "US", boston: "US", chicago: "US", denver: "US", atlanta: "US", miami: "US", dallas: "US", houston: "US", "washington dc": "US", "palo alto": "US", "mountain view": "US",
  toronto: "CA", vancouver: "CA", montreal: "CA", ottawa: "CA", bangalore: "IN", bengaluru: "IN", mumbai: "IN", delhi: "IN", hyderabad: "IN", pune: "IN", singapore: "SG", dubai: "AE", "abu dhabi": "AE", riyadh: "SA", doha: "QA", sydney: "AU", melbourne: "AU", tokyo: "JP",
};

const CURRENCY: Record<string, string> = { NG: "NGN", GH: "GHS", KE: "KES", ZA: "ZAR", EG: "EGP", RW: "RWF", UG: "UGX", TZ: "TZS", US: "USD", GB: "GBP", CA: "CAD", AU: "AUD", IN: "INR", AE: "AED", SG: "SGD", CH: "CHF", SE: "SEK", DE: "EUR", FR: "EUR", NL: "EUR", IE: "EUR", ES: "EUR", PT: "EUR", IT: "EUR", BE: "EUR", AT: "EUR", FI: "EUR" };

export const plain = (s: string): string =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9+#]+/g, " ")
    .trim();

const names = new Intl.DisplayNames(["en"], { type: "region" });
const byCode = new Map<string, { name: string; dial: string }>();
const lookup: [string, string][] = []; // [plain phrase, code], longest first
for (const pair of DIAL.split(" ")) {
  const code = pair.slice(0, 2);
  const name = names.of(code) ?? code;
  byCode.set(code, { name, dial: pair.slice(2) });
  for (const n of new Set([plain(name), ...(ALIASES[code] ?? [])])) lookup.push([n, code]);
  if (DEMONYMS[code]) lookup.push([plain(DEMONYMS[code]), code]);
}
lookup.sort((a, b) => b[0].length - a[0].length);

/** First country named anywhere in the text (country, nationality, or a known city). */
export function countryIn(text: string | null | undefined): string | null {
  if (!text) return null;
  // "US"/"U.S." only counts in capitals: "join us" is not a country
  if (/\bU\.?S\.?(A\.?)?(?![a-z])/.test(text)) return "US";
  if (/\bU\.?K\.?(?![a-z])/.test(text)) return "GB";
  const hay = ` ${plain(text)} `;
  for (const [phrase, code] of lookup) if (phrase !== "american" && hay.includes(` ${phrase} `)) return code;
  for (const [city, code] of Object.entries(CITIES)) if (hay.includes(` ${city} `)) return code;
  if (/,\s?(AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|IL|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC)\b/.test(text)) return "US";
  return null;
}

export const countryName = (code: string | null | undefined): string => (code ? byCode.get(code)?.name ?? "" : "");
export const dialCode = (code: string | null | undefined): string => (code ? byCode.get(code)?.dial ?? "" : "");
export const demonym = (code: string | null | undefined): string => (code ? DEMONYMS[code] ?? "" : "");
export const currencyOf = (code: string | null | undefined): string => (code ? CURRENCY[code] ?? "USD" : "USD");
/** Every phrasing a country <select> might use, best first. */
export const countryPhrases = (code: string): string[] => [countryName(code), ...(ALIASES[code] ?? []), code];

/** Split "+2348012345678" into its dial code and the national number. */
export function splitPhone(phone: string, fallbackCountry: string | null): { dial: string; national: string } {
  const digits = phone.replace(/[^\d+]/g, "");
  if (digits.startsWith("+") || digits.startsWith("00")) {
    const rest = digits.replace(/^(\+|00)/, "");
    const home = dialCode(fallbackCountry);
    if (home && rest.startsWith(home)) return { dial: home, national: rest.slice(home.length) };
    const hit = [...byCode.values()].filter((c) => rest.startsWith(c.dial)).sort((a, b) => b.dial.length - a.dial.length)[0];
    if (hit) return { dial: hit.dial, national: rest.slice(hit.dial.length) };
    return { dial: "", national: rest };
  }
  return { dial: dialCode(fallbackCountry), national: digits };
}
