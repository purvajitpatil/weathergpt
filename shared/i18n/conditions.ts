/** Sky conditions in the eight supported languages, from WMO weather codes. */
export const LANGS = ["en", "hi", "mr", "ta", "te", "bn", "gu", "kn"] as const;
export type Lang = (typeof LANGS)[number];
export const isLang = (v: unknown): v is Lang => LANGS.includes(v as Lang);

export type Condition = "clear" | "mostly_clear" | "partly_cloudy" | "overcast" | "fog" | "drizzle" | "freezing_rain" | "rain_light" | "rain" | "rain_heavy"
  | "snow_light" | "snow" | "snow_heavy" | "showers" | "snow_showers" | "thunderstorm" | "hail";

//                       en, hi, mr, ta, te, bn, gu, kn
const NAMES: Record<Condition, string[]> = {
  clear: ["Clear", "साफ़ आसमान", "निरभ्र", "தெளிவான வானம்", "నిర్మలం", "পরিষ্কার আকাশ", "સ્વચ્છ આકાશ", "ಶುಭ್ರ ಆಕಾಶ"],
  mostly_clear: ["Mostly clear", "ज़्यादातर साफ़", "बहुतांश निरभ्र", "பெரும்பாலும் தெளிவு", "ఎక్కువగా నిర్మలం", "প্রায় পরিষ্কার", "મોટે ભાગે સ્વચ્છ", "ಬಹುತೇಕ ಶುಭ್ರ"],
  partly_cloudy: ["Partly cloudy", "आंशिक बादल", "अंशतः ढगाळ", "ஓரளவு மேகமூட்டம்", "పాక్షికంగా మేఘావృతం", "আংশিক মেঘলা", "આંશિક વાદળછાયું", "ಭಾಗಶಃ ಮೋಡ"],
  overcast: ["Overcast", "बादल छाए हुए", "ढगाळ", "மேகமூட்டம்", "మేఘావృతం", "মেঘলা", "વાદળછાયું", "ಮೋಡ ಕವಿದ"],
  fog: ["Fog", "कोहरा", "धुके", "மூடுபனி", "పొగమంచు", "কুয়াশা", "ધુમ્મસ", "ಮಂಜು"],
  drizzle: ["Drizzle", "फुहार", "रिमझिम", "தூறல்", "జల్లు", "গুঁড়ি গুঁড়ি বৃষ্টি", "ઝરમર", "ತುಂತುರು ಮಳೆ"],
  freezing_rain: ["Freezing rain", "जमने वाली बारिश", "गोठणारा पाऊस", "உறைபனி மழை", "గడ్డకట్టే వర్షం", "হিমায়িত বৃষ্টি", "થીજતો વરસાદ", "ಹೆಪ್ಪುಗಟ್ಟುವ ಮಳೆ"],
  rain_light: ["Light rain", "हल्की बारिश", "हलका पाऊस", "லேசான மழை", "తేలికపాటి వర్షం", "হালকা বৃষ্টি", "હળવો વરસાદ", "ಹಗುರ ಮಳೆ"],
  rain: ["Rain", "बारिश", "पाऊस", "மழை", "వర్షం", "বৃষ্টি", "વરસાદ", "ಮಳೆ"],
  rain_heavy: ["Heavy rain", "भारी बारिश", "जोरदार पाऊस", "கனமழை", "భారీ వర్షం", "ভারী বৃষ্টি", "ભારે વરસાદ", "ಭಾರೀ ಮಳೆ"],
  snow_light: ["Light snow", "हल्की बर्फ़बारी", "हलकी बर्फवृष्टी", "லேசான பனிப்பொழிவு", "తేలికపాటి మంచు", "হালকা তুষারপাত", "હળવી હિમવર્ષા", "ಹಗುರ ಹಿಮಪಾತ"],
  snow: ["Snow", "बर्फ़बारी", "बर्फवृष्टी", "பனிப்பொழிவு", "మంచు కురుపు", "তুষারপাত", "હિમવર્ષા", "ಹಿಮಪಾತ"],
  snow_heavy: ["Heavy snow", "भारी बर्फ़बारी", "जोरदार बर्फवृष्टी", "கடும் பனிப்பொழிவு", "భారీ మంచు", "ভারী তুষারপাত", "ભારે હિમવર્ષા", "ಭಾರೀ ಹಿಮಪಾತ"],
  showers: ["Showers", "बौछारें", "पावसाच्या सरी", "மழைச்சாரல்", "వర్షపు జల్లులు", "দমকা বৃষ্টি", "વરસાદી ઝાપટાં", "ಮಳೆ ಸುರಿತ"],
  snow_showers: ["Snow showers", "बर्फ़ की बौछारें", "बर्फाच्या सरी", "பனிச்சாரல்", "మంచు జల్లులు", "তুষার ঝাপটা", "બરફનાં ઝાપટાં", "ಹಿಮ ಸುರಿತ"],
  thunderstorm: ["Thunderstorm", "आंधी-तूफ़ान", "गडगडाटी वादळ", "இடியுடன் கூடிய மழை", "ఉరుములతో కూడిన వర్షం", "বজ্রঝড়", "ગાજવીજ સાથે વરસાદ", "ಗುಡುಗು ಸಹಿತ ಮಳೆ"],
  hail: ["Thunderstorm with hail", "ओलों के साथ तूफ़ान", "गारपिटीसह वादळ", "ஆலங்கட்டி மழை", "వడగళ్ల వాన", "শিলাসহ বজ্রঝড়", "કરા સાથે વરસાદ", "ಆಲಿಕಲ್ಲು ಮಳೆ"],
};

export function conditionOf(code: number | null | undefined): Condition | undefined {
  if (code === undefined || code === null) return undefined;
  if (code === 0) return "clear";
  if (code === 1) return "mostly_clear";
  if (code === 2) return "partly_cloudy";
  if (code === 3) return "overcast";
  if (code === 45 || code === 48) return "fog";
  if (code >= 51 && code <= 55) return "drizzle";
  if (code === 56 || code === 57 || code === 66 || code === 67) return "freezing_rain";
  if (code === 61) return "rain_light";
  if (code === 63) return "rain";
  if (code === 65 || code === 82) return "rain_heavy";
  if (code === 71 || code === 77) return "snow_light";
  if (code === 73) return "snow";
  if (code === 75) return "snow_heavy";
  if (code === 80 || code === 81) return "showers";
  if (code === 85 || code === 86) return "snow_showers";
  if (code === 95) return "thunderstorm";
  if (code === 96 || code === 99) return "hail";
  return undefined;
}

export function conditionText(code: number | null | undefined, lang: string, fallback = ""): string {
  const c = conditionOf(code);
  return c ? NAMES[c][Math.max(0, LANGS.indexOf(lang as Lang))] : fallback;
}
