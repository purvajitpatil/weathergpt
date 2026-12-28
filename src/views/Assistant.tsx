import { useEffect, useRef, useState } from "react";
import { MessageSquarePlus, Mic, MicOff, Send, Sparkles, ThumbsDown, ThumbsUp, Volume2, VolumeX } from "lucide-react";
import { ApiError, hasSession, own } from "../lib/api";
import { askAssistant, continueRun, type Answer, type Outcome, type Progress } from "../lib/ask";
import { choosePlace, toPlace, type Place } from "../lib/store";
import type { AgentsStatus, ApprovalCard } from "../lib/types";
import { useApi } from "../lib/useApi";
import { canListen, canSpeak, listen, speak, stopSpeaking } from "../lib/voice";
import { AnswerText, Approval, Rich, Tools, Writing } from "../components/Answer";
import { Button, IconButton, Notice, Status, useApp } from "../components/ui";

interface Turn { id: number; q: string; place: Place | null; progress?: Progress; answer?: Answer; approval?: ApprovalCard; error?: string; resumeId?: string; rated?: "up" | "down" }
interface Past { id: string; location?: string; createdAt: string }
interface PastMessage { id: string; role: string; content: string }
/** Kept while the app is open, so looking at another page does not lose the conversation. */
let memory: { turns: Turn[]; conversationId?: string } = { turns: [] };
let counter = 0;
let listener: ((turns: Turn[]) => void) | null = null;
/** An answer goes on arriving while another page is open. */
const save = (change: (list: Turn[]) => Turn[]) => { memory.turns = change(memory.turns); listener?.(memory.turns); };

export function Assistant({ place, question, done }: { place: Place | null; question: string | null; done: () => void }) {
  const { t, f, s } = useApp();
  const [turns, setTurns] = useState(memory.turns);
  const [text, setText] = useState("");
  const [listening, setListening] = useState<(() => void) | null>(null);
  const [voiceNote, setVoiceNote] = useState("");
  const [reading, setReading] = useState<number | null>(null);
  const [past, setPast] = useState<Past[] | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const ai = useApi<AgentsStatus>("/agents/status", 5);
  const busy = turns.some((x) => !x.answer && !x.error && !x.approval);
  useEffect(() => { listener = setTurns; setTurns(memory.turns); return () => { listener = null; }; }, []);

  const run = async (id: number, work: (show: (p: Progress) => void) => Promise<Outcome>) => {
    const change = (c: Partial<Turn>) => save((l) => l.map((x) => (x.id === id ? { ...x, ...c } : x)));
    try {
      const o = await work((progress) => change({ progress }));
      memory.conversationId = (o.answer ? o.answer.conversationId : o.conversationId) ?? memory.conversationId;
      change(o.answer ? { answer: o.answer } : { approval: o.approval });
    } catch (err) {
      const e = err instanceof ApiError ? err : new ApiError(0, "error", String(err));
      change({ error: e.code === "offline" ? t("offline") : e.code === "interrupted" ? t("interruptedNote") : e.message, resumeId: e.code === "interrupted" ? (e.data as { executionId?: string } | undefined)?.executionId : undefined });
    }
  };
  const send = async (q: string, at: Place | null = place) => {
    const query = q.trim();
    if (!query) return;
    const id = ++counter;
    setText("");
    save((l) => [...l, { id, q: query, place: at }]);
    await run(id, (show) => askAssistant(query, { place: at, conversationId: memory.conversationId, show }));
  };
  const goOn = (x: Turn) => {
    save((l) => l.map((y) => (y.id === x.id ? { ...y, error: undefined, progress: undefined } : y)));
    void run(x.id, (show) => continueRun(x.resumeId!, show));
  };

  const asked = useRef<string | null>(null);
  useEffect(() => { if (question && asked.current !== question) { asked.current = question; void send(question); done(); } }, [question]);
  useEffect(() => { if (turns.length > 0) end.current?.scrollIntoView({ block: "nearest" }); }, [turns]);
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
    if (speak(x.answer!.text, x.answer!.language as typeof s.lang, () => setReading(null))) setReading(x.id);
    else setVoiceNote(t("noVoiceOutput"));
  };
  const rate = async (x: Turn, rating: "up" | "down") => {
    await own("POST", "/assistant/feedback", { messageId: x.answer!.messageId, rating }).then(() => save((l) => l.map((y) => (y.id === x.id ? { ...y, rated: rating } : y))), () => undefined);
  };
  const fresh = () => { memory = { turns: [] }; setTurns([]); setPast(null); };

  return (
    <div className="mx-auto flex min-h-[calc(100dvh-9rem)] max-w-3xl flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-4">
        <div><h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">{t("assistant")}</h1><p className="text-sm text-muted">{place ? t("askingAbout", { place: place.name }) : t("noPlaceChosen")}</p></div>
        <div className="flex gap-2">{turns.length > 0 && <Button onClick={fresh}><MessageSquarePlus className="size-4" aria-hidden />{t("newChat")}</Button>}
          {hasSession() && turns.length === 0 && <Button onClick={() => own<{ conversations: Past[] }>("GET", "/assistant/conversations").then((d) => setPast(d.conversations), () => setPast([]))}>{t("earlierChats")}</Button>}</div>
      </div>
      <div className="flex-1 space-y-6 pb-4" aria-live="polite">
        {turns.length === 0 && !past && <div className="space-y-4 pt-6">
          <p className="max-w-xl text-lg">{t("assistantIntro")}</p>
          {ai.data && <p data-testid="ai-state" className="flex items-start gap-2 text-sm text-muted"><Sparkles className="mt-0.5 size-4 shrink-0" aria-hidden />{ai.data.ai.configured && ai.data.ai.model ? t("aiReady", { model: ai.data.ai.model.replace(/^.*\//, "") }) : t(ai.data.ai.configured ? "startingAi" : "aiOff")}</p>}
          <div className="grid gap-2 sm:grid-cols-2">{(["q_rain", "q_outdoor", "q_weekend", "q_air", "q_warnings", "q_models", "q_trip", "q_watch"] as const).map((k) => <button key={k} type="button" onClick={() => void send(t(k))} className="min-h-16 rounded-3xl bg-surface px-5 py-4 text-left text-[15px] font-medium hover:bg-accent-soft">{t(k)}</button>)}</div>
        </div>}
        {turns.length === 0 && past && <Earlier list={past} />}
        {turns.map((x) => (
          <div key={x.id} className="space-y-3">
            <p className="ml-auto w-fit max-w-[85%] break-words rounded-3xl rounded-br-lg bg-accent px-5 py-3 text-[15px] text-on-accent">{x.q}</p>
            {x.error ? <Notice kind="warning">{x.error}<div className="mt-2 flex flex-wrap gap-2">{x.resumeId && <Button kind="primary" onClick={() => goOn(x)}>{t("continue")}</Button>}<Button onClick={() => { save((l) => l.filter((y) => y.id !== x.id)); void send(x.q, x.place); }}>{t("tryAgain")}</Button></div></Notice>
              : x.approval ? <Approval id={x.approval.id} spec={x.approval.spec} />
              : !x.answer ? <Writing progress={x.progress} /> : (
                <>
                  <Tools list={x.progress?.tools ?? []} />
                  <AnswerText answer={x.answer}>
                    {x.answer.candidates && <ul className="flex flex-wrap gap-2">{x.answer.candidates.map((c) => <li key={`${c.latitude},${c.longitude}`}><Button onClick={() => { const p = toPlace(c); choosePlace(p); void send(x.q, p); }}>{c.fullLabel}</Button></li>)}</ul>}
                    <div className="flex flex-wrap items-center gap-1">
                      <Status state={x.answer.dataStatus} />
                      {canSpeak() && <IconButton label={t(reading === x.id ? "stopReading" : "readAloud")} onClick={() => read(x)}>{reading === x.id ? <VolumeX className="size-4" aria-hidden /> : <Volume2 className="size-4" aria-hidden />}</IconButton>}
                      <IconButton label={t("helpful")} aria-pressed={x.rated === "up"} onClick={() => void rate(x, "up")}><ThumbsUp className={`size-4 ${x.rated === "up" ? "text-accent" : ""}`} aria-hidden /></IconButton>
                      <IconButton label={t("notHelpful")} aria-pressed={x.rated === "down"} onClick={() => void rate(x, "down")}><ThumbsDown className={`size-4 ${x.rated === "down" ? "text-accent" : ""}`} aria-hidden /></IconButton>
                      <span className="text-xs text-muted">{x.answer.model ? t("writtenBy", { model: x.answer.model }) : t("writtenByRules")}</span>
                    </div>
                    {x.answer.disclaimer && <p className="text-xs text-muted">{x.answer.disclaimer}</p>}
                    {x === turns[turns.length - 1] && x.answer.followUps.length > 0 && <div className="flex flex-wrap gap-2">{x.answer.followUps.map((q) => <Button key={q} onClick={() => void send(q)}>{q}</Button>)}</div>}
                  </AnswerText>
                </>
              )}
          </div>
        ))}
        <div ref={end} />
      </div>
      <form onSubmit={(e) => { e.preventDefault(); if (!busy) void send(text); }} className="sticky bottom-[calc(4.75rem+env(safe-area-inset-bottom))] rounded-[2rem] border border-line bg-surface p-2 shadow-lg lg:bottom-4">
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
