/**
 * WeatherGPT — reference library for "what does it mean" questions.
 *
 * Every entry was read at the listed URL on the `retrievedAt` date and summarised in our
 * own words. Entries whose source could not be opened are not included: NDMA's site did
 * not answer, so heat guidance comes from IMD and flood guidance from the US NWS.
 * Do not add text that nobody has checked against its source.
 */
interface LibraryDocument {
  id: string;
  publisher: string;
  title: string;
  url: string;
  language: string;
  documentType: "pdf" | "html" | "guidance" | "glossary" | "advisory";
  publishedAt?: string;
  retrievedAt: string;
  version?: string;
  license?: string;
  crop?: string;
  state?: string;
  hazard?: string;
}

export interface VerifiedKnowledgeEntry {
  doc: LibraryDocument;
  text: string;
}

const RETRIEVED = "2026-12-28";
type Meta = Partial<LibraryDocument>;
const entry = (id: string, publisher: string, title: string, url: string, text: string, meta: Meta = {}): VerifiedKnowledgeEntry => ({
  doc: { id, publisher, title, url, language: "en", documentType: "guidance", retrievedAt: RETRIEVED, ...meta }, text,
});

export const VERIFIED_CORPUS: VerifiedKnowledgeEntry[] = [
  entry("imd-rain", "India Meteorological Department", "IMD rainfall intensity classes", "https://mausam.imd.gov.in/imd_latest/contents/pdf/forecasting_sop.pdf",
    "IMD classes for rainfall in 24 hours: light rain is 2.5 to 15.5 mm, moderate rain 15.6 to 64.4 mm, heavy rain 64.5 to 115.5 mm, very heavy rain 115.6 to 204.4 mm, and extremely heavy rain 204.5 mm or more.",
    { publishedAt: "2021-03", version: "SOP-2021", hazard: "severe_weather" }),
  entry("imd-colours", "India Meteorological Department", "IMD warning colours for heat", "https://internal.imd.gov.in/section/nhac/dynamic/FAQ_heat_wave.pdf",
    "IMD uses four warning colours. A green colour means no action is needed. A yellow alert means be updated. An orange warning means be prepared. A red warning means take action. The colour tells people how much to prepare, not how certain the forecast is.",
    { hazard: "severe_weather" }),
  entry("imd-heatwave", "India Meteorological Department", "IMD heat wave criteria", "https://internal.imd.gov.in/section/nhac/dynamic/FAQ_heat_wave.pdf",
    "What is a heat wave: IMD considers a heat wave once the maximum temperature reaches at least 40 °C in the plains or 30 °C in hilly regions. A heat wave is 4.5 to 6.4 °C above normal, and a severe heat wave more than 6.4 °C above normal. By actual maximum, 45 °C is a heat wave and 47 °C a severe one. At coastal stations the maximum must be 37 °C or higher with a departure of at least 4.5 °C.",
    { hazard: "heatwave" }),
  entry("imd-heat-safety", "India Meteorological Department", "Heat illness signs and precautions", "https://internal.imd.gov.in/section/nhac/dynamic/FAQ_heat_wave.pdf",
    "Heat safety: avoid the sun and strenuous outdoor work between 12 noon and 3 pm, drink water often even when not thirsty, wear light, loose, light-coloured cotton, and never leave children or pets in a parked vehicle. Heat exhaustion shows as heavy sweating, weakness, cold pale skin, headache, dizziness or nausea. Heat stroke means a body temperature of 40 °C or more with confusion, seizures or unconsciousness. It is a medical emergency: call emergency services.",
    { hazard: "heatwave" }),
  entry("nws-heatindex", "US National Weather Service", "What is the heat index?", "https://www.weather.gov/ama/heatindex",
    "The heat index, or apparent temperature, is what the temperature feels like to the body when humidity is combined with air temperature. High humidity slows the evaporation of sweat, so the body cools less. Heat index charts assume shade; full sunshine can add up to 8 °C (15 °F).",
    { publishedAt: "2025-08-13", hazard: "heatwave", documentType: "glossary" }),
  entry("nws-lightning", "US National Weather Service", "Thunderstorm and lightning safety", "https://www.weather.gov/tsa/dsp_safetymain",
    "Lightning and thunderstorm safety: if you hear thunder, go indoors and stay in until 30 minutes after the last thunder. A hard-topped metal vehicle gives some protection if you do not touch metal. Rubber shoes and tyres give none. Avoid corded phones, plumbing, wires and fences during the storm.",
    { publishedAt: "2016-09-27", hazard: "thunderstorm" }),
  entry("nws-flood", "US National Weather Service", "Flood safety on roads", "https://www.weather.gov/tsa/dsp_safetymain",
    "Flood safety: about 15 cm (six inches) of fast-moving flood water can knock over an adult, and about 60 cm (two feet) of rushing water can carry away most vehicles. If a road is flooded, turn around and do not drive or walk through it.",
    { publishedAt: "2016-09-27", hazard: "flood" }),
  entry("nws-pop", "US National Weather Service", "What probability of precipitation means", "https://www.weather.gov/ffc/pop",
    "Probability of precipitation, or chance of rain, is the chance that a given point in the forecast area gets at least 0.25 mm (0.01 inch) of rain in the stated period. A 40 percent chance of rain does not mean that it rains 40 percent of the time or over 40 percent of the area.",
    { documentType: "glossary" }),
  entry("ecmwf-ensemble", "ECMWF", "Ensemble weather forecasting", "https://www.ecmwf.int/en/about/media-centre/focus/2017/fact-sheet-ensemble-weather-forecasting",
    "An ensemble forecast is a set of forecasts started from slightly different conditions to show the range of possible weather. The atmosphere is chaotic, so small differences at the start can grow large. A small spread between the forecasts means less uncertainty; a large spread means more. In a reliable ensemble, events forecast at 70 percent happen in about 70 percent of cases.",
    { publishedAt: "2017-03-23", documentType: "glossary" }),
  entry("wmo-cyclone", "World Meteorological Organization", "Classification of tropical cyclones", "https://wmo.int/content/classification-of-tropical-cyclones",
    "What is a cyclone: a tropical cyclone is classified by its maximum sustained wind. Below 63 km/h it is a tropical depression. Above 63 km/h it is a tropical storm and gets a name. Above 116 km/h it is called a hurricane, a typhoon, a tropical cyclone or a very severe cyclonic storm. These are names for the same kind of storm in different ocean basins.",
    { publishedAt: "2023-09-20", hazard: "cyclone" }),
  entry("wmo-normals", "World Meteorological Organization", "Climatological normals", "https://community.wmo.int/site/knowledge-hub/programmes-and-initiatives/climate-services/wmo-climatological-normals",
    "Climate normals are averages of weather over 30 years, currently 1991 to 2020. They describe what is usual for a place, so \"above normal\" compares today's weather with that 30-year average. Weather is what happens on a given day; climate is the long-term pattern.",
    { documentType: "glossary" }),
  entry("who-air", "World Health Organization", "WHO air quality guideline levels", "https://cdn.who.int/media/docs/default-source/who-compendium-on-health-and-environment/who_compendium_chapter2.pdf",
    "WHO air quality guidelines from 2021: PM2.5 should stay at or below 5 µg/m³ as a yearly average and 15 µg/m³ over 24 hours. PM10: 15 µg/m³ yearly and 45 µg/m³ over 24 hours. Exposure above these levels raises the risk of heart disease, respiratory disease and lung cancer. PM2.5 is particle pollution finer than 2.5 micrometres.",
    { publishedAt: "2024", version: "Compendium 2024 update", hazard: "air_quality" }),
  entry("cpcb-aqi", "Government of India (PIB)", "India's National Air Quality Index", "https://www.pib.gov.in/newsite/printrelease.aspx?relid=110654&reg=48&lang=2",
    "India's National Air Quality Index (AQI) has six categories: good 0 to 50, satisfactory 51 to 100, moderately polluted 101 to 200, poor 201 to 300, very poor 301 to 400, and severe 401 to 500. It covers eight pollutants, mostly as 24-hour averages. The worst pollutant sets the index. Indian and US AQI numbers are not interchangeable.",
    { publishedAt: "2014-10-17", hazard: "air_quality" }),
  entry("epa-aqi", "US EPA AirNow", "US Air Quality Index basics", "https://www.airnow.gov/aqi/aqi-basics/",
    "The US Air Quality Index (AQI): good 0 to 50, moderate 51 to 100, unhealthy for sensitive groups 101 to 150, unhealthy 151 to 200, very unhealthy 201 to 300, hazardous 301 and above. From 101, people with heart or lung disease, older adults and children may feel effects before others.",
    { hazard: "air_quality" }),
  entry("fao-water", "Food and Agriculture Organization", "Crop water needs over a season", "https://www.fao.org/4/s2022e/s2022e07.htm",
    "Approximate crop water need over the whole growing period: rice 450 to 700 mm, wheat 450 to 650 mm, maize 500 to 800 mm, soybean 450 to 700 mm, cotton 700 to 1300 mm, sugarcane 1500 to 2500 mm, bean 300 to 500 mm. Sensitivity to drought is high for rice and sugarcane, medium to high for maize and bean, low to medium for wheat and soybean, and low for cotton.",
    { documentType: "advisory", crop: "all" }),
  entry("fao-stages", "Food and Agriculture Organization", "Crop growth stages and water use", "https://www.fao.org/4/s2022e/s2022e02.htm",
    "Crop growth stages: initial, crop development, mid-season and late season. Water use peaks in mid-season, which includes flowering and grain setting. In the initial stage it is about half of that peak. Sunny, hot, dry and windy weather raises crop water need; cool, humid, cloudy and calm weather lowers it.",
    { documentType: "advisory", crop: "all" }),
  entry("icar-kharif", "Indian Council of Agricultural Research", "Kharif agro-advisories 2025: water and weather", "https://icar.org.in/sites/default/files/Circulars/ICAR-En-Kharif-Agro-Advisories-for-Farmers-2025.pdf",
    "ICAR kharif 2025 advice for Andhra Pradesh: drain excess water from rice early, because more than 1 to 2 days under water at the boot or flowering stage harms panicle emergence. Sow rainfed maize only after more than 50 mm of rain. Drain waterlogged cotton quickly. For blackgram and greengram, flowering and pod formation are the critical irrigation stages, and standing water should be avoided throughout.",
    { publishedAt: "2025-05", documentType: "advisory", crop: "all" }),
  entry("imd-gkms", "India Meteorological Department", "Agromet advisory service (GKMS)", "https://agromet.imd.gov.in/current_news/download/SOP_GKMS.pdf",
    "India's Gramin Krishi Mausam Sewa issues district agromet advisories twice a week, on Tuesday and Friday. Each bulletin gives the past five days of weather, a five-day forecast and crop advice linked to the growth stage. Farmers should use the bulletin of their own district for field decisions.",
    { publishedAt: "2020", documentType: "advisory", crop: "all" }),
  entry("own-models", "WeatherGPT", "How WeatherGPT's own trained models work", "https://github.com/purvajitpatil/weathergpt/blob/master/docs/ML_MODEL_EVALUATION.md",
    "WeatherGPT's machine learning estimates start from the free global GFS forecast and correct it with what weather stations measured in the past. They give the chance of rain, heavy rain and strong wind within 24 hours, a corrected temperature and the usual size of its error. They were tested on stations and months that were not used for training. They are not official warnings and can be wrong, above all for local storms.",
    { documentType: "guidance" }),
];

export interface KnowledgeHit {
  id: string;
  title: string;
  publisher: string;
  url: string;
  publishedAt?: string;
  retrievedAt: string;
  version?: string;
  text: string;
  score: number;
}

/** Everyday words for the same things. They are searched, never shown and never quoted. */
const ALSO: Record<string, string> = {
  "imd-rain": "millimetre how much light moderate very extremely heavy downpour cloudburst category",
  "imd-colours": "code colour alert level warning green yellow orange red be updated take action prepared difference",
  "imd-heatwave": "hot temperature plains hills coast declare declared severe degrees limit",
  "imd-heat-safety": "protect family children elderly old people extreme heat stroke exhaustion sunstroke symptoms signs safe safety drink water do hot summer",
  "nws-heatindex": "feels like feel hotter humid humidity sweat apparent temperature muggy",
  "nws-lightning": "safe under tree open field indoors car thunder strike storm shelter wait minutes distance",
  "nws-flood": "deep water float car vehicle drive road walk street underpass safe flooded inches cm",
  "nws-pop": "chance percent percentage 30 40 50 60 rain probability likely",
  "ecmwf-ensemble": "many several forecasts models run same time uncertainty uncertain confidence spread different reliable accurate sure",
  "wmo-cyclone": "hurricane typhoon tropical storm depression difference wind speed name category",
  "wmo-normals": "normal average usual typical climate baseline 30 years month temperature",
  "who-air": "safe limit dangerous healthy health harmful pollution particles dust fine pm2.5 pm10 lungs heart",
  "cpcb-aqi": "indian india aqi good satisfactory moderate poor very severe category pollutant scale",
  "epa-aqi": "colour purple maroon orange yellow red green sensitive groups children asthma elderly unhealthy hazardous number bad outdoor exercise",
  "fao-water": "need needs litre irrigation much rice wheat sugarcane cotton maize total season thirsty",
  "fao-stages": "when most water flowering vegetative ripening initial late mid critical irrigate",
  "icar-kharif": "drain waterlogging waterlogged field sow sowing monsoon soybean paddy rice after heavy rain",
  "own-models": "machine learning ml ai estimate trained model accuracy accurate skill your prediction correction built",
  "imd-gkms": "farm farmer farmers bulletin district advisory where get agriculture village how often",
};

const STOP = new Set("a an the of in on at to for and or is are was be do does did what which who why how when it its this that with by from i you we they my your can should would could mean means meaning explain tell me about there any if have has not no as than up".split(" "));
const stem = (w: string) => w.replace(/(ings?|ed|es|s)$/, (m, _g, at: number) => (at >= 3 ? "" : m));
const tokens = (s: string) => (s.toLowerCase().normalize("NFKD").match(/[\p{L}\p{N}.]+/gu) ?? []).map((w) => w.replace(/^\.+|\.+$/g, "")).filter((w) => w && !STOP.has(w)).map(stem);

const DOCS = VERIFIED_CORPUS.map((e) => {
  const words = [...tokens(e.doc.title), ...tokens(e.doc.title), ...tokens(e.doc.publisher), ...tokens(e.text), ...tokens(ALSO[e.doc.id] ?? "")];
  const tf = new Map<string, number>();
  for (const w of words) tf.set(w, (tf.get(w) ?? 0) + 1);
  return { e, tf, length: words.length };
});
const AVG = DOCS.reduce((a, d) => a + d.length, 0) / DOCS.length;

/** Keyword (BM25) retrieval. Needs at least half of the query's words, so off-topic questions return nothing. */
export function searchLibrary(query: string, topK = 3): KnowledgeHit[] {
  const q = [...new Set(tokens(query))];
  if (q.length === 0) return [];
  const idf = (w: string) => { const n = DOCS.filter((d) => d.tf.has(w)).length; return Math.log(1 + (DOCS.length - n + 0.5) / (n + 0.5)); };
  return DOCS.map((d) => {
    const found = q.filter((w) => d.tf.has(w));
    const score = found.reduce((sum, w) => { const f = d.tf.get(w)!; return sum + (idf(w) * f * 2.2) / (f + 1.2 * (0.25 + (0.75 * d.length) / AVG)); }, 0);
    return { d, score, coverage: found.length / q.length };
  })
    .filter((x) => x.coverage >= 0.5 && x.score >= 1.5)
    .sort((a, b) => b.score - a.score).slice(0, topK)
    .map(({ d: { e }, score }) => toHit(e, Math.round(score * 100) / 100));
}

const toHit = ({ doc, text }: VerifiedKnowledgeEntry, score: number): KnowledgeHit => ({
  id: doc.id, title: doc.title, publisher: doc.publisher, url: doc.url, publishedAt: doc.publishedAt, retrievedAt: doc.retrievedAt, version: doc.version, text, score,
});

/** Turns texts into vectors that hold their meaning. */
export type Embed = (texts: string[]) => Promise<number[][]>;

/** Embeddings from Hugging Face. Without a key there are none, and keyword search works alone. */
export function huggingFaceEmbed(apiKey?: string, model = "BAAI/bge-m3", fetchImpl: typeof fetch = fetch): Embed | null {
  if (!apiKey) return null;
  return async (texts) => {
    const res = await fetchImpl(`https://router.huggingface.co/hf-inference/models/${model}/pipeline/feature-extraction`, {
      method: "POST", signal: AbortSignal.timeout(8_000),
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` }, body: JSON.stringify({ inputs: texts }),
    });
    if (!res.ok) throw new Error(`Embedding service returned HTTP ${res.status}`);
    const v = (await res.json()) as number[][];
    if (!Array.isArray(v) || v.length !== texts.length || !v.every((x) => Array.isArray(x) && typeof x[0] === "number")) throw new Error("Unexpected embedding response");
    return v;
  };
}

const cosine = (a: number[], b: number[]) => {
  let [dot, na, nb] = [0, 0, 0];
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] ** 2; nb += b[i] ** 2; }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
};
const MIN_SIMILARITY = 0.5;
const vectors = new WeakMap<Embed, Promise<number[][]>>();

/** Hybrid retrieval: keyword and meaning ranks merged. Falls back to keywords when embeddings fail. */
export async function searchHybrid(query: string, embed: Embed | null, topK = 3): Promise<{ hits: KnowledgeHit[]; method: "hybrid" | "keyword" }> {
  const keyword = searchLibrary(query, VERIFIED_CORPUS.length);
  if (!embed) return { hits: keyword.slice(0, topK), method: "keyword" };
  try {
    let docs = vectors.get(embed);
    if (!docs) {
      docs = embed(VERIFIED_CORPUS.map((e) => `${e.doc.title}\n${e.text}`));
      vectors.set(embed, docs);
      docs.catch(() => vectors.delete(embed));
    }
    const [all, [q]] = await Promise.all([docs, embed([query])]);
    const near = VERIFIED_CORPUS.map((e, i) => ({ e, sim: cosine(q, all[i]) })).filter((x) => x.sim >= MIN_SIMILARITY).sort((a, b) => b.sim - a.sim);
    const rank = new Map<string, number>();
    keyword.forEach((h, i) => rank.set(h.id, (rank.get(h.id) ?? 0) + 1 / (60 + i)));
    near.forEach((x, i) => rank.set(x.e.doc.id, (rank.get(x.e.doc.id) ?? 0) + 1 / (60 + i)));
    const hits = [...rank].sort((a, b) => b[1] - a[1]).slice(0, topK).map(([id, score]) => toHit(VERIFIED_CORPUS.find((e) => e.doc.id === id)!, score));
    return { hits, method: "hybrid" };
  } catch {
    return { hits: keyword.slice(0, topK), method: "keyword" };
  }
}
