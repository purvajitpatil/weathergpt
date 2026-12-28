/**
 * WeatherGPT — Query understanding (deterministic).
 *
 * Turns a question in any of the eight supported languages into intent, time
 * bucket, crop and place mention WITHOUT an LLM. Latin keywords match whole
 * words ("now" is not in "snow"). Indian-script keywords match the start of a word,
 * because those languages attach endings ("ऊस" sugarcane is not in "पाऊस" rain).
 */
import type { Intent, TimeBucket, QueryUnderstanding, ResolvedLocation } from "../core/models";
import { coordinateLocation, findAliasMention, findInAliasIndex, normalizeText, parseCoordinates } from "./locationService";

type Terms = { latin: RegExp; indic?: RegExp };
const terms = (latin: string, ...indic: string[]): Terms => ({
  latin: new RegExp(`\\b(?:${latin})\\b`, "i"), indic: indic.length > 0 ? new RegExp(`(?<![\\p{L}\\p{M}])(?:${indic.join("|")})`, "u") : undefined,
});
const has = (text: string, t: Terms) => t.latin.test(text) || !!t.indic?.test(text);
/** "What does an orange warning mean?" asks for a definition, not for active warnings. */
const DEFINITION = /\bwhat (?:do|does|is|are)\b.*\b(?:means?|meaning|stands? for)\b|\bmeaning of\b|\bdefin(?:e|ition)\b|म्हणजे काय|का मतलब|என்றால் என்ன|అంటే ఏమిటి|মানে কী|એટલે શું|ಎಂದರೇನು/i;

const T = {
  agri: terms("crops?|farm(?:er|ers|ing)?|sow(?:ing)?|harvest(?:ing)?|irrigat(?:e|ion|ing)|pesticides?|spray(?:ing)?|fertili[sz]ers?|soybean|cotton|wheat|rice|paddy|maize|sugarcane|onions?|pulses|lentils?|chickpeas?|kheti|fasal",
    "फसल", "पिक", "पीक", "शेती", "पेरणी", "सिंचन", "सिंचाई", "कीटकनाशक", "कीटनाशक", "खेती", "किसान", "फवारणी", "छिड़काव", "सोयाबीन", "कापूस", "कपास", "गहू", "गेहूं", "तांदूळ", "धान", "ऊस", "गन्ना", "कांदा", "मका", "मक्का",
    "பயிர்", "விவசாய", "பாசன", "நெல்", "பருத்தி", "పంట", "రైతు", "సాగు", "వరి", "పత్తి", "ফসল", "চাষ", "কৃষ", "ধান", "সেচ", "પાક", "ખેતી", "ખેડૂત", "કપાસ", "ઘઉં", "ಬೆಳೆ", "ಕೃಷಿ", "ರೈತ", "ಭತ್ತ", "ಹತ್ತಿ"),
  disaster: terms("cyclones?|hurricanes?|typhoons?|floods?|flooding|landslides?|earthquakes?|tsunamis?|disasters?|wildfires?",
    "चक्रीवादळ", "चक्रवात", "तूफान", "पूर येण", "महापूर", "पुराचा", "बाढ़", "बाढ", "भूकंप", "भूस्खलन", "त्सुनामी", "सुनामी", "வெள்ள", "புயல்", "நிலநடுக்க", "వరద", "తుఫాను", "భూకంప", "বন্যা", "ঘূর্ণিঝড়", "ভূমিকম্প", "પૂર આવ", "વાવાઝોડ", "ભૂકંપ", "ಪ್ರವಾಹ", "ಚಂಡಮಾರುತ", "ಭೂಕಂಪ"),
  warning: terms("warnings?|alerts?|danger(?:ous)?|advisor(?:y|ies)|evacuat(?:e|ion)",
    "इशारा", "इशारे", "चेतावनी", "चेतावणी", "सतर्क", "अलर्ट", "எச்சரிக்கை", "హెచ్చరిక", "সতর্ক", "ચેતવણી", "ಎಚ್ಚರಿಕೆ"),
  aqi: terms("aqi|air quality|pollut(?:ion|ed)|smog|pm ?2\\.?5|pm ?10",
    "हवेची गुणवत्ता", "वायु गुणवत्ता", "हवा की गुणवत्ता", "प्रदूषण", "காற்றின் தர", "காற்று தர", "மாசு", "గాలి నాణ్యత", "కాలుష్య", "বায়ুর মান", "বাতাসের মান", "দূষণ", "હવાની ગુણવત્તા", "પ્રદૂષણ", "ಗಾಳಿಯ ಗುಣಮಟ್ಟ", "ಮಾಲಿನ್ಯ"),
  compare: terms("vs|versus|compare[ds]?|comparison|difference between|(?:hotter|colder|warmer|cooler|wetter|drier) than", "तुलना", "ஒப்பிட", "పోల్చ", "তুলনা", "સરખામણી", "ಹೋಲಿಕೆ", "ಹೋಲಿಸ"),
  history: terms("yesterday|last (?:week|month|year)|past (?:week|month|\\d+ days)|histor(?:y|ical)", "काल ", "मागील", "पिछले", "बीते", "நேற்று", "கடந்த", "నిన్న", "గత ", "গতকাল", "গত ", "ગઈકાલ", "ગયા ", "ನಿನ್ನೆ", "ಕಳೆದ"),
  travel: terms("travel(?:l?ing)?|trip|driv(?:e|ing)|road trip|route|commut(?:e|ing)", "प्रवास", "यात्रा", "सफर", "பயண", "ప్రయాణ", "ভ্রমণ", "যাত্রা", "મુસાફરી", "પ્રવાસ", "ಪ್ರಯಾಣ"),
  marine: terms("waves?|swell|sea state|marine|surf(?:ing)?|sailing|fishermen", "समुद्र", "लाटा", "लहर", "கடல்", "அலை", "సముద్ర", "అల", "সমুদ্র", "ঢেউ", "દરિયા", "ಸಮುದ್ರ", "ಅಲೆ"),
  outdoor: terms("run(?:ning)?|jog(?:ging)?|cycl(?:e|ing)|hik(?:e|ing)|picnic|cricket|football|outdoors?|outside|beach|wedding|event", "मैदानी", "बाहर", "धावणे", "வெளியே", "బయట", "বাইরে", "બહાર", "ಹೊರಗೆ"),
  confidence: terms("how (?:sure|certain|confident|reliable|accurate)|confidence|uncertaint(?:y|ies)|models? (?:agree|disagree)", "कितपत खात्री", "कितना भरोसा"),
  explain: terms("what (?:is|are|does|do)|why|explain|meaning of|how does", "म्हणजे काय", "क्या है", "क्यों", "का होत", "என்றால் என்ன", "ఏమిటి", "అంటే", "কী ", "কেন", "શું છે", "ಎಂದರೇನು"),
  rain: terms("rain(?:s|y|ing|fall)?|showers?|drizzle|umbrella|precipitation|paus|baarish|barish|padel|snow(?:s|ing|fall)?",
    "पाऊस", "पावस", "बारिश", "वर्षा", "भिज", "மழை", "వర్షం", "వాన", "বৃষ্টি", "વરસાદ", "ಮಳೆ"),
  temp: terms("temperatures?|hot|cold|heat|warm|cool|chilly|freezing", "गरम", "गर्म", "थंड", "ठंड", "तापमान", "उष्ण", "வெப்ப", "குளிர்", "ఉష్ణోగ్రత", "వేడి", "చలి", "তাপমাত্রা", "গরম", "ঠান্ডা", "તાપમાન", "ગરમી", "ઠંડ", "ತಾಪಮಾನ", "ಬಿಸಿ", "ಚಳಿ"),
  wind: terms("winds?|windy|gusts?|breez(?:e|y)|gale", "वारा", "वाऱ्या", "हवा", "காற்று", "గాలి", "বাতাস", "પવન", "ಗಾಳಿ"),
  humidity: terms("humid(?:ity)?|muggy", "आर्द्रता", "नमी", "दमट", "ஈரப்பத", "తేమ", "আর্দ্রতা", "ભેજ", "ತೇವಾಂಶ"),
  forecast: terms("forecast|outlook|next \\d+ days|this week", "अंदाज", "पूर्वानुमान", "முன்னறிவிப்பு", "సూచన", "পূর্বাভাস", "આગાહી", "ಮುನ್ಸೂಚನೆ"),
  greeting: terms("hi+|hello|hey+|namaste|good (?:morning|evening|afternoon)", "नमस्ते", "नमस्कार", "வணக்கம்", "నమస్కారం", "নমস্কার", "হ্যালো", "નમસ્તે", "ನಮಸ್ಕಾರ"),
  uv: terms("uv|ultraviolet|sunscreen|sunburn"),
};

const TIME = {
  tomorrow: terms("tomorrow|tmrw|udya|kal(?!.*\\b(?:tha|thi|hua|hui)\\b)", "उद्या", "कल", "நாளை", "రేపు", "আগামীকাল", "কাল", "આવતીકાલ", "કાલે", "ನಾಳೆ"),
  tonight: terms("tonight", "आज रात्री", "आज रात", "இன்றிரவு", "இன்று இரவு", "ఈ రాత్రి", "আজ রাত", "આજે રાત", "ಇಂದು ರಾತ್ರಿ"),
  evening: terms("evening", "संध्याकाळ", "सायंकाळ", "शाम", "மாலை", "సాయంత్రం", "সন্ধ্যা", "સાંજ", "ಸಂಜೆ"),
  weekend: terms("weekend|saturday|sunday", "शनिवार", "रविवार", "सप्ताहांत", "வார இறுதி", "వారాంత", "সপ্তাহান্ত", "સપ્તાહાંત", "ವಾರಾಂತ್ಯ"),
  week: terms("next week|coming week|this week|next \\d+ days|7 days", "पुढील आठवड", "या आठवड", "अगले हफ्ते", "इस हफ्ते", "अगले सप्ताह", "அடுத்த வார", "ఈ వారం", "వచ్చే వారం", "আগামী সপ্তাহ", "આવતા અઠવાડિય", "ಮುಂದಿನ ವಾರ"),
  hours: terms("next \\d+ hours?|(?:coming|next) (?:few )?hours?|soon"),
  today: terms("today|aaj", "आज", "இன்று", "ఈ రోజు", "ఈరోజు", "আজ", "આજ", "ಇಂದು"),
};

const SCRIPTS: [RegExp, string][] = [
  [/[\u0B80-\u0BFF]/, "ta"], [/[\u0C00-\u0C7F]/, "te"], [/[\u0980-\u09FF]/, "bn"], [/[\u0A80-\u0AFF]/, "gu"], [/[\u0C80-\u0CFF]/, "kn"],
];
const MARATHI = /[ळ]|पाऊस|पावस|आहे|नाही|काय|मध्ये|उद्या|होईल|पडेल|कसे|कशी|करावी|मला|आणि|चा |ची |चे |ात\b/;

export type QueryLanguage = "en" | "hi" | "mr" | "ta" | "te" | "bn" | "gu" | "kn" | "code-mixed" | "unknown";

export function detectLanguage(raw: string): QueryLanguage {
  const s = raw.trim();
  if (!s) return "unknown";
  for (const [script, lang] of SCRIPTS) if (script.test(s)) return lang as QueryLanguage;
  if (/[\u0900-\u097F]/.test(s)) return MARATHI.test(s) ? "mr" : "hi";
  return /\b(paus|baarish|barish|padel|udya|kal|mausam|aaj)\b/i.test(s) ? "code-mixed" : "en";
}

export function detectLanguageCode(raw: string): string {
  const lang = detectLanguage(raw);
  return lang === "code-mixed" || lang === "unknown" ? "en" : lang;
}

export function detectIntent(q: string): Intent {
  if (DEFINITION.test(q)) return "explanation";
  if (has(q, T.agri)) return "agriculture";
  if (has(q, T.compare)) return "comparison";
  if (has(q, T.warning)) return "warning";
  if (has(q, T.disaster)) return "disaster";
  if (has(q, T.aqi)) return "aqi";
  if (has(q, T.marine)) return "marine";
  if (has(q, T.confidence)) return "confidence";
  if (has(q, T.history)) return "historical";
  if (has(q, T.travel)) return "travel";
  // "What is a heat index?" wants an explanation; "What is the temperature?" wants data.
  if (has(q, T.explain) && !/\b(weather|temperature|forecast|humidity|chance|wind)\b/i.test(q) && !has(q, TIME.today) && !has(q, TIME.tomorrow)) return "explanation";
  if (has(q, T.rain)) return "precipitation";
  if (has(q, T.outdoor)) return "outdoor";
  if (has(q, TIME.week) || has(q, TIME.weekend) || has(q, T.forecast)) return "forecast";
  if (has(q, T.temp)) return has(q, TIME.tomorrow) ? "forecast" : "temperature";
  if (has(q, T.wind)) return "wind";
  if (has(q, T.humidity) || has(q, T.uv)) return "current_weather";
  if (has(q, TIME.tomorrow) || has(q, TIME.tonight)) return "forecast";
  // Short messages only: "Hi, what is it like in Oslo?" is a weather question.
  if (has(q, T.greeting) && q.trim().split(/\s+/).length <= 3) return "greeting";
  return "current_weather";
}

export function detectTime(q: string): { bucket: TimeBucket; label: string } {
  const tomorrow = has(q, TIME.tomorrow);
  const evening = has(q, TIME.evening);
  if (tomorrow && evening) return { bucket: "tomorrow_evening", label: "tomorrow evening" };
  if (/(?:24|२४)\s*(?:h\b|hours?\b|hrs?\b|घं|तास|மணி|గంట|ঘ|કલાક|ಗಂಟೆ)/i.test(q)) return { bucket: "next_day", label: "in the next 24 hours" };
  if (has(q, TIME.weekend)) return { bucket: "weekend", label: "this weekend" };
  if (has(q, TIME.week)) return { bucket: "week", label: "over the next days" };
  if (tomorrow) return { bucket: "tomorrow", label: "tomorrow" };
  if (has(q, TIME.hours)) return { bucket: "next_hours", label: "in the next few hours" };
  if (has(q, TIME.tonight)) return { bucket: "tonight", label: "tonight" };
  if (evening) return { bucket: "evening", label: "this evening" };
  if (has(q, TIME.today)) return { bucket: "today", label: "today" };
  return { bucket: "now", label: "now" };
}

export function detectVariables(q: string): string[] {
  const vars = ([["precipitation", T.rain], ["temperature", T.temp], ["wind", T.wind], ["humidity", T.humidity], ["aqi", T.aqi], ["uv", T.uv]] as const)
    .filter(([, t]) => has(q, t)).map(([name]) => name as string);
  return vars.length > 0 ? vars : ["overall"];
}

const CROPS: [string, Terms][] = [
  ["soybean", terms("soy(?:a|bean|beans)?", "सोयाबीन")],
  ["cotton", terms("cotton", "कापूस", "कपाशी", "कपास", "பருத்தி", "పత్తి", "তুলা", "કપાસ", "ಹತ್ತಿ")],
  ["wheat", terms("wheat", "गहू", "गेहूं", "கோதுமை", "గోధుమ", "গম", "ઘઉં", "ಗೋಧಿ")],
  ["rice", terms("rice|paddy", "तांदूळ", "भात", "धान", "चावल", "நெல்", "వరి", "ধান", "ડાંગર", "ಭತ್ತ")],
  ["sugarcane", terms("sugar ?cane", "ऊस", "गन्ना", "கரும்பு", "చెరకు", "আখ", "શેરડી", "ಕಬ್ಬು")],
  ["maize", terms("maize|corn", "मका", "मक्का", "மக்காச்சோளம்", "మొక్కజొన్న", "ভুট্টা", "મકાઈ", "ಜೋಳ")],
  ["pulses", terms("pulses|lentils?|chickpeas?|gram|tur|moong|urad", "डाळ", "दाल", "तूर", "हरभरा", "चना", "பருப்பு", "పప్పు", "ডাল", "કઠોળ", "ಬೇಳೆ")],
  ["onion", terms("onions?", "कांदा", "प्याज", "வெங்காயம்", "ఉల్లి", "পেঁয়াজ", "ડુંગળી", "ಈರುಳ್ಳಿ")],
];

export function detectCrop(q: string): string | undefined {
  return CROPS.find(([, t]) => has(q, t))?.[0];
}

/** Keeps every script intact. */
export function normalizeQuery(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

const NOT_PLACES = new Set(("a an the my our your this that these those here there next coming few last past now today tonight tomorrow yesterday morning afternoon evening night noon midnight " +
  "weekend week month year day days hour hours monday tuesday wednesday thursday friday saturday sunday area city town place location region country state field farm crop crops " +
  "go going hot cold warm cool wet dry windy sunny cloudy humid rainy snowy clear raining snowing show tell give check please hi hello hey about more less much many up out " +
  "good bad best better nice great fun safe wise time way chance chances picnic match wedding party walk run ride game outing visit trip " +
  "kal aaj udya parso abhi kya hai hoga hogi hoti mausam baarish barish paus garmi thand mein kitna kitni kaisa kaisi " +
  "me us him her them it is are was will be going to and or with by on at in for of from vs versus than please thanks general fact case " +
  "goes gets reaches exceeds crosses drops rises stays becomes turns above below beyond before after until while during because whenever " +
  "spraying sowing harvest harvesting irrigation running cycling hiking walking travel driving outdoor outdoors sleeping kids children people farmers sensitive groups rain snow wind weather " +
  "temperature humidity forecast air quality soybean cotton wheat rice sugarcane maize pulses onion celsius fahrenheit english hindi marathi tamil telugu bengali gujarati kannada " +
  "january february march april may june july august september october november december current look looking like some any how what when where why who should can could would do does did if so").split(" "));

const PLACE_WORD = "[\\p{L}\\p{M}][\\p{L}\\p{M}'’.-]*";
const PLACE_RE = new RegExp(`(?:^|\\s)(?:in|at|for|near|around|over|from|to|between|compare|is)\\s+(${PLACE_WORD}(?:[ ,]+(?!(?:in|at|near|around|from|to)\\s)${PLACE_WORD}){0,4})`, "giu");

const AFTER_PLACE_RE = new RegExp(`(${PLACE_WORD}(?: ${PLACE_WORD}){0,2}?)\\s+(?:mein|madhe|madhye)(?=\\s|[?!.,]|$)`, "giu");

/** Cut a captured run of words down to the part that can be a place name. */
function trimPlace(run: string): string | undefined {
  const words = run.replace(/[?!.]+$/, "").split(/([ ,]+)/);
  const kept: string[] = [];
  for (let i = 0; i < words.length; i += 2) {
    const w = words[i].replace(/[.,]+$/, "");
    if (!w || NOT_PLACES.has(w.toLowerCase())) {
      if (kept.length === 0) continue;
      break;
    }
    if (kept.length > 0) kept.push(words[i - 1].includes(",") ? ", " : " ");
    kept.push(w);
  }
  const out = kept.join("").trim();
  return out.length >= 2 ? out : undefined;
}

/** Places the question names, in order: "compare Oslo and Cairo" → ["Oslo", "Cairo"]. */
export function placePhrases(raw: string): string[] {
  // "in Pune falls below 10 degrees": here "falls" is not part of the name, as it is in "Niagara Falls".
  const query = normalizeQuery(raw).replace(/ falls (?=(?:below|under|to)\b)/g, " drops ");
  const out: string[] = [];
  const add = (p?: string) => {
    if (p && !out.some((x) => x.toLowerCase() === p.toLowerCase())) out.push(p);
  };
  const pair = query.match(new RegExp(`(?:compare|between|is)?\\s*(${PLACE_WORD}(?: ${PLACE_WORD}){0,3}?)\\s+(?:vs\\.?|versus|and|with|than|to)\\s+(${PLACE_WORD}(?: ${PLACE_WORD}){0,3})`, "iu"));
  if (pair && (has(query, T.compare) || has(query, T.travel))) {
    const left = pair[1].replace(/^.*\b(?:compare|between|from|in|is|the|weather)\s+/i, "");
    add(trimPlace(left.replace(/\b(?:hotter|colder|warmer|cooler|wetter|drier)\b/gi, "")));
    add(trimPlace(pair[2]));
    if (out.length === 2) return out;
    out.length = 0;
  }
  for (const m of query.matchAll(PLACE_RE)) add(trimPlace(m[1]));
  // Hindi and Marathi in Latin letters put the word after the name: "Kal Nashik mein baarish hogi?"
  for (const m of query.matchAll(AFTER_PLACE_RE)) add(trimPlace(m[1]));
  // "is it hot in Oslo": a name written like a name goes first.
  const isName = (p: string) => /^[^a-z]/.test(p);
  return [...out.filter(isName), ...out.filter((p) => !isName(p))];
}

/** Capitalised words without "in" or "at" in front: "Paris weather tomorrow". Only a hint, because sentences start with capitals too. */
export function placeHints(raw: string): string[] {
  const named = placePhrases(raw).map((p) => p.toLowerCase());
  return [...normalizeQuery(raw).matchAll(/\p{Lu}[\p{L}\p{M}'’-]+(?: \p{Lu}[\p{L}\p{M}'’-]+)*/gu)]
    .map((m) => trimPlace(m[0]) ?? "").filter((p) => p && !p.toLowerCase().split(" ").every((w) => NOT_PLACES.has(w)) && !named.includes(p.toLowerCase())).slice(0, 2);
}

/** A place we can name without a network call: coordinates or a known city. */
export function extractPlace(query: string): ResolvedLocation | null {
  const coords = parseCoordinates(query);
  if (coords) return coordinateLocation(coords.lat, coords.lon);
  const exact = findInAliasIndex(query);
  if (exact) return exact;
  // "Surat Thani" names a place of its own, so a longer phrase beats the city hidden inside it.
  const phrases = placePhrases(query);
  if (phrases.length > 0 && /^[\x20-\x7e]*$/.test(query)) {
    const known = findInAliasIndex(phrases[0]);
    if (known) return known;
    if (findAliasMention(phrases[0])) return null;
    if (/^[A-Z]/.test(phrases[0])) return null;
  }
  return findAliasMention(query);
}

export function understand(raw: string): QueryUnderstanding {
  const normalizedQuery = normalizeQuery(raw);
  const extractedPlace = extractPlace(normalizedQuery) ?? undefined;
  return {
    rawQuery: raw,
    intent: detectIntent(normalizedQuery),
    placePhrases: placePhrases(normalizedQuery),
    placeHints: placeHints(normalizedQuery),
    extractedPlace,
    variables: detectVariables(normalizedQuery),
    timeRange: detectTime(normalizedQuery),
    language: detectLanguageCode(normalizedQuery),
    cropHint: detectCrop(normalizedQuery),
    resolution: extractedPlace ? "resolved" : "partial",
    normalizedQuery,
  };
}

export { normalizeText };
