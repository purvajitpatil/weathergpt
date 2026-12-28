/** Speech through the browser. Not every browser has it, so both parts can be missing. */
import type { Lang } from "../../shared/i18n/conditions";

const TAG: Record<Lang, string> = { en: "en-IN", hi: "hi-IN", mr: "mr-IN", ta: "ta-IN", te: "te-IN", bn: "bn-IN", gu: "gu-IN", kn: "kn-IN" };
export const canListen = () => !!(window.SpeechRecognition ?? window.webkitSpeechRecognition);
export const canSpeak = () => "speechSynthesis" in window;

export function listen(lang: Lang, on: { text: (t: string, final: boolean) => void; end: (error?: string) => void }): () => void {
  const Recognition = (window.SpeechRecognition ?? window.webkitSpeechRecognition)!;
  const r = new Recognition();
  r.lang = lang === "en" ? navigator.language.startsWith("en") ? navigator.language : TAG.en : TAG[lang];
  r.interimResults = true;
  r.continuous = false;
  let error: string | undefined;
  r.onresult = (e) => on.text([...Array(e.results.length)].map((_, i) => e.results[i][0].transcript).join(" "), e.results[e.results.length - 1].isFinal);
  r.onerror = (e) => { error = e.error; };
  r.onend = () => on.end(error);
  r.start();
  return () => r.stop();
}

/** False when this device has no voice for the language. */
export function speak(text: string, lang: Lang, onEnd: () => void): boolean {
  const voices = speechSynthesis.getVoices();
  const voice = voices.find((v) => v.lang.toLowerCase().startsWith(lang));
  if (voices.length > 0 && !voice) return false;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text.replace(/[*_`#]/g, ""));
  u.lang = voice?.lang ?? TAG[lang];
  if (voice) u.voice = voice;
  u.onend = onEnd;
  u.onerror = onEnd;
  speechSynthesis.speak(u);
  return true;
}
export const stopSpeaking = () => { if (canSpeak()) speechSynthesis.cancel(); };
