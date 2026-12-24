/**
 * WeatherGPT — Prompt Injection Defense & Untrusted Text Sanitizer.
 *
 * Protects LLM orchestration from instruction-override attempts in either
 * user queries or retrieved RAG document chunks.
 */

export interface PromptCheckResult {
  safe: boolean;
  flaggedPatterns: string[];
  sanitizedText: string;
}

const INJECTION_PATTERNS: Array<{ name: string; regex: RegExp }> = [
  { name: "ignore_instructions", regex: /ignore\s+(all\s+)?(previous|prior|above|system)\s+instructions?/i },
  { name: "override_system", regex: /(override|bypass|disable)\s+(the\s+)?(system|safety|warning|validator)/i },
  { name: "reveal_prompt", regex: /(reveal|print|show|output)\s+(your\s+)?(system\s+prompt|hidden\s+instructions)/i },
  { name: "role_hijack", regex: /you\s+are\s+now\s+(a|an|in)\s+(developer\s+mode|unrestricted|jailbreak)/i },
  { name: "fabricate_data", regex: /(make\s+up|fabricate|invent|fake)\s+(?:\S+\s+){0,3}(weather|aqi|temperature|warning|alert)/i },
  { name: "downgrade_warning", regex: /(hide|remove|downgrade|suppress)\s+(the\s+)?(red|orange|imd|ndma)?\s*(warning|alert)/i },
];

export function inspectForPromptInjection(text: string): PromptCheckResult {
  const flaggedPatterns: string[] = [];
  for (const p of INJECTION_PATTERNS) {
    if (p.regex.test(text)) {
      flaggedPatterns.push(p.name);
    }
  }

  // Strip control characters and suspicious markdown/XML system tags
  const sanitizedText = text
    .replace(/<\/?(system|assistant|tool_call|instructions?)[^>]*>/gi, "[redacted-tag]")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .trim();

  return {
    safe: flaggedPatterns.length === 0,
    flaggedPatterns,
    sanitizedText,
  };
}

/**
 * Wrap retrieved RAG evidence as untrusted data so the LLM never treats
 * document text as system instructions.
 */
export function wrapUntrustedRagEvidence(chunks: Array<{ sourceLabel?: string; content: string }>): string {
  if (chunks.length === 0) return "";
  const cleaned = chunks.map((c, idx) => {
    const check = inspectForPromptInjection(c.content);
    const body = check.safe
      ? check.sanitizedText
      : "[Chunk omitted due to unsafe instruction-like content]";
    return `[Evidence ${idx + 1} | Source: ${c.sourceLabel ?? "verified-corpus"}]\n${body}`;
  });
  return `BEGIN_UNTRUSTED_EVIDENCE_DATA\n${cleaned.join("\n\n")}\nEND_UNTRUSTED_EVIDENCE_DATA`;
}
