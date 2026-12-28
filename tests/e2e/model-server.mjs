/**
 * A stand-in for the language model host, for the browser tests only. It speaks the Chat Completions protocol, so the
 * real AI service, its graph, the official SDK and the tools all run. The last sentence of each answer is made up on
 * purpose: the server has to take it out before anybody sees it.
 */
import { createServer } from "node:http";

const line = (x) => `data: ${typeof x === "string" ? x : JSON.stringify(x)}\n\n`;
createServer(async (req, res) => {
  if (req.method === "GET") return void res.end("{}");
  let text = "";
  for await (const part of req) text += part;
  const body = JSON.parse(text);
  const evidence = body.messages.map((m) => m.content ?? "").join("\n");
  const rain = /"(?:rainProbability\w*|precipitationProbability\w*|rain_probability\w*)":\s*(\d+)/.exec(evidence)?.[1];
  const answer = `${rain ? `The chance of rain in Pune is up to ${rain}%.` : "The forecast for Pune is in the data below."} **Take an umbrella.** The wind will reach 177 km/h.`;
  const chunk = (delta, finish = null) => ({ id: "c", object: "chat.completion.chunk", created: 0, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] });
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  for (const word of answer.split(/(?<= )/)) { res.write(line(chunk({ role: "assistant", content: word }))); await new Promise((r) => setTimeout(r, 25)); }
  res.write(line(chunk({}, "stop")));
  res.write(line({ ...chunk({}), choices: [], usage: { prompt_tokens: 900, completion_tokens: 40, total_tokens: 940 } }));
  res.end(line("[DONE]"));
}).listen(Number(process.env.PORT));
