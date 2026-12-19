import createClient from "openapi-fetch";
import type { components, paths } from "./schema";

export type Schemas = components["schemas"];

const WORKSPACE_KEY = "veridair.workspace";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export const workspaceStore = {
  get: () => (typeof window === "undefined" ? null : localStorage.getItem(WORKSPACE_KEY)),
  set: (id: string) => localStorage.setItem(WORKSPACE_KEY, id),
  clear: () => localStorage.removeItem(WORKSPACE_KEY),
};

function workspaceHeader(): Record<string, string> {
  const id = workspaceStore.get();
  return id ? { "X-Workspace-Id": id } : {};
}

export const api = createClient<paths>({ baseUrl: "" });
api.use({
  onRequest({ request }) {
    for (const [name, value] of Object.entries(workspaceHeader())) request.headers.set(name, value);
    return request;
  },
});

function messageFrom(status: number, problem: unknown): string {
  const { detail, title, errors } = (problem ?? {}) as Partial<Schemas["Problem"]>;
  const field = errors?.[0] as { field?: string; message?: string } | undefined;
  if (field?.message) return `${field.field}: ${field.message}`;
  return detail ?? title ?? (status >= 500 ? "The server had a problem" : "Something went wrong");
}

type Result<T> = { data?: T; error?: unknown; response: Response };

/** The data, or an ApiError whose message can be shown to the user. */
export async function unwrap<T>(call: Promise<Result<T>>): Promise<T> {
  let result: Result<T>;
  try {
    result = await call;
  } catch {
    throw new ApiError(0, "Can't reach the server. Check your connection.");
  }
  if (!result.response.ok) {
    throw new ApiError(result.response.status, messageFrom(result.response.status, result.error));
  }
  return result.data as T;
}

/** Splits a byte stream into server-sent events. Comments and heartbeats are dropped. */
export async function* parseEvents(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<{ event: string; data: string }> {
  const reader = body.pipeThrough(new TextDecoderStream() as never).getReader();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = (await reader.read()) as ReadableStreamReadResult<string>;
      if (done) return;
      buffer += value;
      let end: number;
      while ((end = buffer.indexOf("\n\n")) >= 0) {
        const lines = buffer.slice(0, end).split("\n");
        buffer = buffer.slice(end + 2);
        const data = lines.filter((l) => l.startsWith("data: ")).map((l) => l.slice(6));
        const event = lines.find((l) => l.startsWith("event: "))?.slice(7) ?? "message";
        if (data.length) yield { event, data: data.join("\n") };
      }
    }
  } finally {
    reader.releaseLock();
  }
}

/** fetch rather than EventSource, because EventSource can't send the workspace header. */
export async function* stream(path: string, init: RequestInit = {}) {
  const response = await fetch(path, {
    ...init,
    headers: { Accept: "text/event-stream", ...workspaceHeader(), ...init.headers },
  });
  if (!response.ok || !response.body) {
    const problem: unknown = await response.json().catch(() => null);
    throw new ApiError(response.status, messageFrom(response.status, problem));
  }
  yield* parseEvents(response.body);
}
