import { useEffect, useRef, useState } from "react";
import { MessageSquarePlus, Mic, MicOff, Send, ThumbsDown, ThumbsUp, Volume2, VolumeX } from "lucide-react";
import { ApiError, hasSession, own } from "../lib/api";
import { choosePlace, toPlace, type Place } from "../lib/store";
import type { ChatReply } from "../lib/types";
import { canListen, canSpeak, listen, speak, stopSpeaking } from "../lib/voice";
import { Button, IconButton, Notice, Status, useApp } from "../components/ui";

interface Turn { id: number; q: string; reply?: ChatReply; error?: string; rated?: "up" | "down" }
interface Past { id: string; location?: string; createdAt: string }
interface PastMessage { id: string; role: string; content: string }
/** Kept while the app is open, so looking at another page does not lose the conversation. */
let memory: { turns: Turn[]; conversationId?: string } = { turns: [] };
let counter = 0;

export function Assistant({ place, question, done }: { place: Place | null; question: string | null; done: () => void }) {
  const { t, f, s } = useApp();
  const [turns, setTurns] = useState(memory.turns);
  const [text, setText] = useState("");
  const [listening, setListening] = useState<(() => void) | null>(null);
  const [voiceNote, setVoiceNote] = useState("");
  const [reading, setReading] = useState<number | null>(null);
  const [past, setPast] = useState<Past[] | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const busy = turns.some((x) => !x.reply && !x.error);
  const save = (change: (list: Turn[]) => Turn[]) => { memory.turns = change(memory.turns); setTurns(memory.turns); };

  const send = async (q: string, at: Place | null = place) => {
    const query = q.trim();
    if (!query) return;
    const id = ++counter;
    setText("");
    save((l) => [...l, { id, q: query }]);
    try {
      const reply = await own<ChatReply>("POST", "/assistant/chat", {
        query, language: s.lang, conversationId: memory.conversationId, units: { temperature: s.temperature, wind: s.wind },
        location: at ? { latitude: Number(at.latitude.toFixed(3)), longitude: Number(at.longitude.toFixed(3)), name: at.name } : undefined,
      });
      memory.conversationId = reply.conversationId;
      save((l) => l.map((x) => (x.id === id ? { ...x, reply } : x)));
    } catch (err) {
      save((l) => l.map((x) => (x.id === id ? { ...x, error: err instanceof ApiError ? (err.code === "offline" ? t("offline") : err.message) : String(err) } : x)));
    }
  };

  const asked = useRef<string | null>(null);
  useEffect(() => { if (question && asked.current !== question) { asked.current = question; void send(question); done(); } }, [question]);
  useEffect(() => { end.current?.scrollIntoView({ block: "nearest" }); }, [turns]);
  useEffect(() => () => stopSpeaking(), []);

  const talk = () => {
    if (listening) return listening();
    if (!canListen()) return setVoiceNote(t("noVoiceInput"));
    setVoiceNote("");
    const stop = listen(s.lang, {
      text: (words, final) => { setText(words); if (final) void send(words); },
      end: (error) => { setListening(null); if (error) setVoiceNote(t(error === "not-allowed" ? "micDenied" : error === "no-speech" ? "noSpeech" : "voiceFailed")); },
    });
    setListening(() => stop);
  };
  const read = (x: Turn) => {
    if (reading === x.id) { stopSpeaking(); return setReading(null); }
    if (speak(x.reply!.chat.answer, x.reply!.chat.language as typeof s.lang, () => setReading(null))) setReading(x.id);
    else setVoiceNote(t("noVoiceOutput"));
  };
  const rate = async (x: Turn, rating: "up" | "down") => {
    await own("POST", "/assistant/feedback", { messageId: x.reply!.messageId, rating }).then(() => save((l) => l.map((y) => (y.id === x.id ? { ...y, rated: rating } : y))), () => undefined);
  };
  const fresh = () => { memory = { turns: [] }; setTurns([]); setPast(null); };

  return (
    <div className="mx-auto flex min-h-[calc(100dvh-9rem)] max-w-3xl flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-4">
        <div><h1 className="text-xl font-semibold">{t("assistant")}</h1><p className="text-sm text-muted">{place ? t("askingAbout", { place: place.name }) : t("noPlaceChosen")}</p></div>
        <div className="flex gap-2">{turns.length > 0 && <Button onClick={fresh}><MessageSquarePlus className="size-4" aria-hidden />{t("newChat")}</Button>}
          {hasSession() && turns.length === 0 && <Button onClick={() => own<{ conversations: Past[] }>("GET", "/assistant/conversations").then((d) => setPast(d.conversations), () => setPast([]))}>{t("earlierChats")}</Button>}</div>
      </div>
      <div className="flex-1 space-y-6 pb-4" aria-live="polite">
        {turns.length === 0 && !past && <div className="space-y-3"><p className="text-sm">{t("assistantIntro")}</p><div className="flex flex-wrap gap-2">{(["q_rain", "q_outdoor", "q_weekend", "q_air", "q_warnings", "q_meaning"] as const).map((k) => <Button key={k} onClick={() => void send(t(k))}>{t(k)}</Button>)}</div></div>}
        {turns.length === 0 && past && <Earlier list={past} />}
        {turns.map((x) => (
          <div key={x.id} className="space-y-3">
            <p className="ml-auto w-fit max-w-[85%] break-words rounded-2xl bg-accent-soft px-4 py-2 text-sm">{x.q}</p>
            {x.error ? <Notice kind="warning">{x.error}<div className="mt-2"><Button onClick={() => { save((l) => l.filter((y) => y.id !== x.id)); void send(x.q); }}>{t("tryAgain")}</Button></div></Notice>
              : !x.reply ? <p role="status" className="animate-pulse text-sm text-muted">{t("checkingData")}</p> : (
                <article data-testid="answer" className="space-y-3 text-sm">
                  <div className="space-y-1.5 text-base leading-relaxed"><Rich text={x.reply.chat.answer} /></div>
                  {x.reply.chat.recommendation && !x.reply.chat.answer.includes(x.reply.chat.recommendation) && <p>{x.reply.chat.recommendation}</p>}
                  {x.reply.candidates && <ul className="flex flex-wrap gap-2">{x.reply.candidates.map((c) => <li key={`${c.latitude},${c.longitude}`}><Button onClick={() => { const p = toPlace(c); choosePlace(p); void send(x.q, p); }}>{c.fullLabel}</Button></li>)}</ul>}
                  {x.reply.citations.length > 0 && <details className="rounded-xl bg-raised p-3 text-xs"><summary className="cursor-pointer font-medium">{t("basedOn", { count: String(x.reply.citations.length) })}</summary>
                    <ul className="mt-2 space-y-1.5">{x.reply.citations.map((c, i) => <li key={i}><span className="font-medium">{t(`kind_${c.kind}`)}:</span> {c.url && /^https?:/.test(c.url) ? <a className="underline" href={c.url} target="_blank" rel="noreferrer">{c.label}</a> : c.label}{c.publishedAt ? ` (${c.publishedAt.slice(0, 10)})` : c.retrievedAt ? ` (${f.ago(c.retrievedAt)})` : ""}</li>)}</ul></details>}
                  <div className="flex flex-wrap items-center gap-1">
                    {x.reply.status === "answered" && x.reply.toolCalls.length > 0 && <Status state={x.reply.dataStatus} />}
                    {canSpeak() && <IconButton label={t(reading === x.id ? "stopReading" : "readAloud")} onClick={() => read(x)}>{reading === x.id ? <VolumeX className="size-4" aria-hidden /> : <Volume2 className="size-4" aria-hidden />}</IconButton>}
                    <IconButton label={t("helpful")} aria-pressed={x.rated === "up"} onClick={() => void rate(x, "up")}><ThumbsUp className={`size-4 ${x.rated === "up" ? "text-accent" : ""}`} aria-hidden /></IconButton>
                    <IconButton label={t("notHelpful")} aria-pressed={x.rated === "down"} onClick={() => void rate(x, "down")}><ThumbsDown className={`size-4 ${x.rated === "down" ? "text-accent" : ""}`} aria-hidden /></IconButton>
                    <span className="text-xs text-muted">{x.reply.llmUsed ? t("writtenBy", { model: x.reply.modelUsed }) : t("writtenByRules")}</span>
                  </div>
                  {x.reply.chat.disclaimer && <p className="text-xs text-muted">{x.reply.chat.disclaimer}</p>}
                  {x === turns[turns.length - 1] && x.reply.chat.followUpSuggestions.length > 0 && <div className="flex flex-wrap gap-2">{x.reply.chat.followUpSuggestions.map((q) => <Button key={q} onClick={() => void send(q)}>{q}</Button>)}</div>}
                </article>
              )}
          </div>
        ))}
        <div ref={end} />
      </div>
      <form onSubmit={(e) => { e.preventDefault(); if (!busy) void send(text); }} className="sticky bottom-20 rounded-3xl border border-line bg-surface p-2 shadow-lg lg:bottom-4">
        {voiceNote && <p role="alert" className="px-3 py-1 text-xs">{voiceNote}</p>}
        <div className="flex items-end gap-1">
          <textarea aria-label={t("askAi")} placeholder={t(listening ? "listening" : "askPlaceholder")} rows={1} maxLength={1000} value={text} onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (!busy) void send(text); } }} className="max-h-32 min-h-10 min-w-0 flex-1 resize-none bg-transparent px-3 py-2 text-base outline-none [field-sizing:content]" />
          <IconButton label={t(listening ? "stopListening" : "speakQuestion")} aria-pressed={!!listening} onClick={talk}>{listening ? <MicOff className="size-5 text-critical" aria-hidden /> : <Mic className="size-5" aria-hidden />}</IconButton>
          <button type="submit" aria-label={t("send")} disabled={busy || !text.trim()} className="grid size-10 shrink-0 place-items-center rounded-full bg-accent text-on-accent"><Send className="size-4" aria-hidden /></button>
        </div>
      </form>
    </div>
  );
}

/** The little markup that answers use: bold, a line in italics and lists. Everything else stays plain text. */
function Rich({ text }: { text: string }) {
  return <>{text.split("\n").filter((l) => l.trim()).map((line, i) => {
    const note = /^_(.+)_$/.exec(line.trim());
    const item = /^\s*[-*] (.+)$/.exec(line);
    const parts = (note?.[1] ?? item?.[1] ?? line).split(/\*\*(.+?)\*\*/g).map((p, k) => (k % 2 ? <strong key={k} className="font-semibold">{p}</strong> : p));
    return <p key={i} className={note ? "text-sm text-muted" : item ? "relative pl-4 before:absolute before:left-0 before:content-['•']" : ""}>{parts}</p>;
  })}</>;
}

function Earlier({ list }: { list: Past[] }) {
  const { t, f } = useApp();
  const [open, setOpen] = useState<{ id: string; messages: PastMessage[] } | null>(null);
  if (list.length === 0) return <p className="text-sm text-muted">{t("noEarlierChats")}</p>;
  return (
    <ul className="divide-y divide-line">{list.map((c) => (
      <li key={c.id} className="py-2">
        <button type="button" aria-expanded={open?.id === c.id} onClick={() => (open?.id === c.id ? setOpen(null) : own<{ messages: PastMessage[] }>("GET", `/assistant/conversations/${c.id}`).then((d) => setOpen({ id: c.id, messages: d.messages }), () => setOpen({ id: c.id, messages: [] })))} className="flex min-h-10 w-full items-center justify-between gap-3 text-left text-sm"><span className="truncate">{c.location ?? t("chat")}</span><span className="shrink-0 text-xs text-muted">{f.ago(c.createdAt)}</span></button>
        {open?.id === c.id && <div className="space-y-2 pb-2 text-sm">{open.messages.map((m) => <div key={m.id} className={m.role === "user" ? "font-medium" : "text-muted"}><Rich text={m.content} /></div>)}</div>}
      </li>
    ))}</ul>
  );
}
