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
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { gzipSync } from "node:zlib";
import { answer, DAY, FILE, keyOf, SPANS } from "./recording.mjs";

const QUESTIONS = new URL("../lib/questions.json", import.meta.url);
const PERSONAS = ["general", "sensitive_group", "outdoor_worker", "school"];
const LANGUAGES = ["en", "ur", "ar", "es"];
const STANDARDS = ["us_epa_2024", "who_aqg_2021"];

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
  const status = await save("/v1/public/demo/status");
  const [report] = await save("/v1/reports");
  if (report) {
    const path = `/v1/reports/${report.id}/download`;
    const pdf = await (await fetch(`${origin}${path}`, { headers })).arrayBuffer();
    answers[path] = { pdf: Buffer.from(pdf).toString("base64") };
  }
  const worst = status.sites.find((s) => s.name === status.worst); // the page advises on this one
  for (const persona of worst ? PERSONAS : [])
    for (const language of LANGUAGES)
      await save("/v1/public/advice", {
        category: worst.category,
        pollutant: worst.pollutant,
        persona,
        language,
      });
  const asked = new Set();
  for (const message of JSON.parse(await readFile(QUESTIONS))) {
    const response = await fetch(`${origin}/v1/agent/chat`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ message }),
    });
    const events = (await response.text())
      .split("\n")
      .filter((line) => line.startsWith("data: "))
      .map((line) => JSON.parse(line.slice(6)));
    answers[`ask ${message}`] = events;
    await save(`/v1/agent/threads/${events[0].thread.id}`);
    asked.add(events[0].thread.id);
  }
  // Other conversations aren't recorded, so nobody could open them.
  const threads = await save("/v1/agent/threads");
  answers["/v1/agent/threads"] = threads.filter((thread) => asked.has(thread.id));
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

async function serve() {
  const port = Number(process.env.PORT ?? 8000);
  createServer((incoming, outgoing) => {
    const { method, url } = incoming;
    const body = method === "GET" || method === "HEAD" ? undefined : Readable.toWeb(incoming);
    answer(new Request(new URL(url, "http://localhost"), { method, body, duplex: "half" }))
      .then((response) => {
        outgoing.writeHead(response.status, Object.fromEntries(response.headers));
        return pipeline(response.body, outgoing);
      })
      .catch(() => outgoing.destroy());
  }).listen(port, "127.0.0.1", () => console.log(`Recorded demo on http://localhost:${port}`));
}

await (process.argv[2] === "record" ? record() : serve());
