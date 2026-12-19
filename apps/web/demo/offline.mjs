/**
 * Run the web app without Docker, on recorded answers.
 *
 *   node demo/offline.mjs record   Save the demo workspace's answers from a running API
 *   node demo/offline.mjs          Serve them on port 8000, with dates moved up to today
 *
 * Only the simulated demo workspace is recorded, never the UCI data, which can't be redistributed.
 */
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { gunzipSync, gzipSync } from "node:zlib";

const FILE = new URL("./recording.json.gz", import.meta.url);
const DAY = 86_400_000;
const SPANS = [1, 7, 30, 90, 365];
const STANDARDS = ["us_epa_2024", "who_aqg_2021"];
const ISO_TIME = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The same question always gets the same key. Dates count only by how many days they cover. */
function keyOf(path, params) {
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

async function record() {
  const origin = process.env.API_URL ?? "http://localhost:8000";
  const login = await fetch(`${origin}/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "demo@example.com", password: process.env.DEMO_PASSWORD }),
  });
  if (!login.ok) throw new Error(`Couldn't sign in: ${login.status}. Is DEMO_PASSWORD right?`);
  const me = await login.json();
  const demo = me.workspaces.find((w) => w.slug === "demo");
  const headers = {
    Cookie: login.headers.get("set-cookie").split(";")[0],
    "X-Workspace-Id": demo.id,
  };

  const answers = { "/v1/me": { ...me, workspaces: [demo] } };
  const save = async (path, params = {}) => {
    const query = new URLSearchParams(params);
    const response = await fetch(`${origin}${path}?${query}`, { headers });
    // A sensor that was never calibrated has no error to chart, so a 404 is an answer too.
    if (!response.ok && response.status !== 404) throw new Error(`${path}: ${response.status}`);
    const body = await response.json();
    answers[keyOf(path, query)] = response.ok ? body : { missing: body };
    return body;
  };
  const now = Math.ceil(Date.now() / 300_000) * 300_000;
  const spans = SPANS.map((days) => ({
    from: new Date(now - days * DAY).toISOString(),
    to: new Date(now).toISOString(),
  }));

  for (const path of [
    "/v1/standards",
    "/v1/sites",
    "/v1/drift",
    "/v1/api-keys",
    "/v1/models/classifier",
  ])
    await save(path);
  await save("/v1/trends", { days: 7 });
  await save("/v1/public/demo/status");
  let sensors = [];
  for (const standard of STANDARDS) {
    await save("/v1/overview", { standard });
    sensors = await save("/v1/sensors", { standard });
    for (const span of spans) await save("/v1/compliance", { standard, ...span });
  }
  for (const { id } of sensors) {
    const path = `/v1/sensors/${id}`;
    await Promise.all([
      save(`${path}/calibrations`),
      save(`${path}/error`),
      save("/v1/drift", { sensor_id: id }),
      ...STANDARDS.map((standard) => save(path, { standard })),
      ...STANDARDS.flatMap((standard) =>
        spans.map((s) => save(`${path}/days`, { standard, ...s })),
      ),
      ...spans.flatMap((s) =>
        [true, false].map((c) => save(`${path}/series`, { calibrated: c, ...s })),
      ),
    ]);
  }
  const packed = gzipSync(JSON.stringify({ recorded: new Date(now).toISOString(), answers }));
  await writeFile(FILE, packed);
  console.log(`${Object.keys(answers).length} answers, ${Math.round(packed.length / 1024)} KB`);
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
  return value;
}

async function serve() {
  const { recorded, answers } = JSON.parse(gunzipSync(await readFile(FILE)));
  const days = Math.floor((Date.now() - Date.parse(recorded)) / DAY);
  const port = Number(process.env.PORT ?? 8000);
  createServer((request, response) => {
    const url = new URL(request.url, "http://localhost");
    const reply = (status, body) => {
      const type = status < 400 ? "application/json" : "application/problem+json";
      response.writeHead(status, { "Content-Type": type }).end(JSON.stringify(body));
    };
    request.resume();
    if (request.method === "POST" && url.pathname === "/v1/auth/login")
      return reply(200, answers["/v1/me"]);
    if (request.method !== "GET")
      return reply(503, { detail: "This is a recording, so nothing can be changed here." });
    const answer = answers[keyOf(url.pathname, url.searchParams)];
    if (answer === undefined) return reply(404, { detail: "This wasn't recorded." });
    if (answer.missing) return reply(404, answer.missing);
    reply(200, shift(answer, days));
  }).listen(port, "127.0.0.1", () => console.log(`Recorded demo on http://localhost:${port}`));
}

await (process.argv[2] === "record" ? record() : serve());
