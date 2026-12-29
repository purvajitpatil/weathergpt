/**
 * WeatherGPT — lets a model's sentences through only when the retrieved data supports them.
 *
 * Text is held until a sentence is complete. A sentence with a number that no tool returned, a promise of safety,
 * a dose, or a warning that nobody issued is dropped and counted. An active severe warning that the model left out
 * is added at the end from the source.
 */
import { SAFETY_CLAIM, DOSE, WARNING_CLAIM, ungroundedNumbers } from "../assistant/copilot";
import type { AgentToolRun } from "./tools";

export interface Issue { type: string; description: string; severity: "error" | "warning" }
type Warning = { title: string; severity: string; authority?: string; source?: string; expiresAt?: string };

/** The marks after the full stop belong to the sentence: "**Take care.** Next one." */
const END = /[.!?।॥][*_"'”’)\]]*(?=\s)|\n/g;
/** Our own names of fields and codes, such as "(ml_derived_risk)", mean nothing to a reader. */
const CODE_IN_BRACKETS = /\s*\(\s*[`"“]?[a-z]+(?:_[a-z]+)+[`"”]?\s*\)/g;
const MAX_CHARS = 4_000;

export class AnswerGate {
  text = "";
  issues: Issue[] = [];
  private held = "";

  constructor(private runs: () => AgentToolRun[], private query: string) {}

  private evidence() { return this.runs().filter((r) => r.data).map((r) => r.data); }
  private warnings(): Warning[] { return this.runs().flatMap((r) => (r.name === "get_weather_warnings" && r.data?.alerts) || []); }

  /** Takes new text and returns what may be shown now. */
  push(chunk: string): string {
    this.held += chunk;
    let out = "";
    let from = 0;
    for (const m of this.held.matchAll(END)) {
      const end = m.index + m[0].length;
      // "3." at the start of a line is a list number, not a sentence.
      if (/^\s*\d+$/.test(this.held.slice(from, m.index))) continue;
      out += this.check(this.held.slice(from, end));
      from = end;
    }
    this.held = this.held.slice(from);
    return out;
  }

  private check(raw: string): string {
    const sentence = raw.replace(CODE_IN_BRACKETS, "");
    if (!sentence.trim()) { if (this.text) this.text += sentence; return this.text ? sentence : ""; }
    if (this.text.length + sentence.length > MAX_CHARS) { this.issue("too_long", "The answer was cut."); return ""; }
    const bad = ungroundedNumbers(sentence, this.evidence(), this.query);
    if (bad.length > 0) return this.drop("ungrounded_number", `A sentence with ${bad.join(", ")} was removed: the number is not in the retrieved data.`);
    if (SAFETY_CLAIM.test(sentence)) return this.drop("fabricated_certainty", "A sentence that promised safety was removed.");
    if (DOSE.test(sentence)) return this.drop("agronomic_dose", "A sentence that named a dose was removed.");
    const referenced = this.runs().some((r) => r.name === "search_knowledge" && r.status === "ok");
    if (this.warnings().length === 0 && !referenced && WARNING_CLAIM.test(sentence) && !/\bno\b|\bnot\b|\bcannot\b|\bif\b/i.test(sentence)) return this.drop("invented_warning", "A sentence about an official warning that is not active was removed.");
    if (this.wrongLevel(sentence)) return this.drop("wrong_warning_level", "A sentence that gave an active warning another level was removed.");
    this.text += sentence;
    return sentence;
  }
  /** A yellow warning must not become a red one. Colours that the sources use themselves are fine, and so are watches for a level. */
  private wrongLevel(sentence: string): boolean {
    const active = new Set(this.warnings().map((w) => w.severity));
    if (active.size === 0 || /\bno\b|\bnot\b|\bcannot\b|\bif\b/i.test(sentence) || this.runs().some((r) => r.name.endsWith("_monitoring_task"))) return false;
    const source = JSON.stringify(this.evidence()).toLowerCase();
    return [...sentence.matchAll(/\b(red|orange|yellow)\s+(?:alert|warning)/gi)].some(([phrase, level]) => !active.has(level.toLowerCase()) && !source.includes(phrase.toLowerCase()));
  }
  private drop(type: string, description: string): string { this.issue(type, description); return ""; }
  private issue(type: string, description: string) { this.issues.push({ type, description, severity: "error" }); }

  /** The model called tools after all, so what it had written was not the answer. */
  reset(): void { this.text = ""; this.held = ""; this.issues = []; }

  finish(): string {
    let out = this.held ? this.check(this.held) : "";
    this.held = "";
    const severe = this.warnings().filter((w) => w.severity === "red" || w.severity === "orange");
    const missing = severe.filter((w) => !this.text.toLowerCase().includes(w.title.toLowerCase().slice(0, 24)));
    if (missing.length === severe.length && severe.length > 0 && this.text) {
      const w = missing.sort((a, b) => (a.severity === "red" ? -1 : 0) - (b.severity === "red" ? -1 : 0))[0];
      const note = `\n\nOfficial ${w.severity} warning: ${w.title} (${w.authority ?? w.source}).`;
      this.text += note;
      out += note;
      this.issues.push({ type: "warning_added", description: "The model did not name an active official warning, so it was added.", severity: "warning" });
    }
    return out;
  }
}
