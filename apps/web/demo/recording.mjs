/**
 * What the API would say, from recorded answers of the simulated demo workspace. offline.mjs
 * serves them on this computer, and app/v1/[...path]/route.ts where only the web app runs.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

// Both start in apps/web. Once the route is bundled, that is the only way to find the file.
export const FILE = join(process.cwd(), "demo/recording.json.gz");
export const DAY = 86_400_000;
export const SPANS = [1, 7, 30, 90, 365];
const ISO_TIME = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATES = /\b\d{4}-\d{2}-\d{2}\b/g;

/** The same question always gets the same key. Dates count only by how many days they cover. */
export function keyOf(path, params) {
  const query = new URLSearchParams(params);
  const [from, to] = [query.get("from"), query.get("to")];
  if (from && to) {
    const days = (Date.parse(to) - Date.parse(from)) / DAY;
    query.set("days", String(SPANS.find((span) => span >= days - 0.1) ?? SPANS.at(-1)));
  }
  query.delete("from");
  query.delete("to");
  query.sort();
  return query.size ? `${path}?${query}` : path;
}

/** Move every timestamp by whole days, so morning peaks stay in the morning. */
function shift(value, days) {
  if (Array.isArray(value)) return value.map((v) => shift(v, days));
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shift(v, days)]));
  if (typeof value !== "string") return value;
  if (ISO_TIME.test(value.slice(0, 19)) && !Number.isNaN(Date.parse(value)))
    return new Date(Date.parse(value) + days * DAY).toISOString();
  if (ISO_DATE.test(value))
    return new Date(Date.parse(value) + days * DAY).toISOString().slice(0, 10);
  if (value.startsWith("http")) return value;
  return value.replace(DATES, (date) => shift(date, days)); // dates inside a sentence
}

/** The agent's steps, one at a time, as if it were working. */
async function* chat(events, days) {
  for (const event of events) {
    yield `event: ${event.type}\ndata: ${JSON.stringify(shift(event, days))}\n\n`;
    await new Promise((resolve) => setTimeout(resolve, event.type === "tool_start" ? 250 : 15));
  }
}

const problem = (status, body) =>
  Response.json(body, { status, headers: { "Content-Type": "application/problem+json" } });

let recording;

/** Answer a request to the API, with the recorded dates moved up to today. */
export async function answer(request) {
  recording ??= readFile(FILE).then((file) => JSON.parse(gunzipSync(file)));
  const { recorded, answers } = await recording;
  const days = Math.floor((Date.now() - Date.parse(recorded)) / DAY);
  const { pathname, searchParams } = new URL(request.url);
  if (request.method === "POST" && pathname === "/v1/agent/chat") {
    const events = answers[`ask ${(await request.json()).message}`];
    if (!events)
      return problem(503, {
        detail: "This is a recording. It only answers the suggested questions.",
      });
    return new Response(
      ReadableStream.from(chat(events, days)).pipeThrough(new TextEncoderStream()),
      {
        headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" },
      },
    );
  }
  if (request.method === "POST" && pathname === "/v1/auth/login")
    return Response.json(answers["/v1/me"]);
  if (request.method !== "GET")
    return problem(503, { detail: "This is a recording, so nothing can be changed here." });
  const found = answers[keyOf(pathname, searchParams)];
  if (found === undefined) return problem(404, { detail: "This wasn't recorded." });
  if (found.missing) return problem(404, found.missing);
  if (found.pdf)
    return new Response(Buffer.from(found.pdf, "base64"), {
      headers: { "Content-Type": "application/pdf" },
    });
  return Response.json(shift(found, days));
}
