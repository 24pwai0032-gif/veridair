"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, stream, type Schemas } from "./api/client";
import { q } from "./queries";

export type ChatEvent = Schemas["ChatEvent"];
export type Step = Schemas["ToolStep"];
export type Message = Schemas["MessageOut"];

/** One answer while it is being written. */
export type Live = {
  question: string;
  /** Messages that were already there when the question was asked. */
  before: Message[];
  steps: (Step | { id: string; name: string; running: true })[];
  text: string;
  withheld: number;
  error: string | null;
  state: "running" | "done" | "stopped";
};

export const begin = (question: string, before: Message[]): Live => ({
  question,
  before,
  steps: [],
  text: "",
  withheld: 0,
  error: null,
  state: "running",
});

export function reduce(live: Live, event: ChatEvent): Live {
  switch (event.type) {
    case "tool_start":
      return {
        ...live,
        steps: [...live.steps, { id: event.id, name: event.name, running: true }],
      };
    case "tool_end":
      return { ...live, steps: live.steps.map((s) => (s.id === event.id ? event : s)) };
    case "text":
      return { ...live, text: live.text + event.text };
    case "withheld":
      return { ...live, withheld: live.withheld + 1 };
    case "error":
      return { ...live, error: event.message };
    case "done":
      return { ...live, state: "done" };
    default:
      return live;
  }
}

/** A stopped or failed answer, kept on screen while the next question is asked. */
export function asMessages(live: Live): Message[] {
  const created_at = new Date().toISOString();
  const id = `unsaved-${live.before.length}`;
  const steps = live.steps.filter((s): s is Step => !("running" in s));
  const text = live.question;
  const question: Message = { id, role: "user", text, steps: [], withheld: 0, created_at };
  const { withheld } = live;
  return [
    ...live.before,
    question,
    {
      ...question,
      id: `${id}-answer`,
      role: "assistant",
      text: live.text || "No answer.",
      steps,
      withheld,
    },
  ];
}

const LOST = "The connection dropped before the answer was finished. Ask again.";

/** Ask, show the answer as it arrives, then hand over to the saved conversation. */
export function useChat(threadId: string | null, onThread: (id: string) => void) {
  const client = useQueryClient();
  const [live, setLive] = useState<Live | null>(null);
  const running = useRef<AbortController | null>(null);
  const last = useRef<Live | null>(null);
  useEffect(() => {
    last.current = live;
  }, [live]);
  useEffect(() => () => running.current?.abort(), []);

  const ask = useCallback(
    async (question: string) => {
      running.current?.abort();
      const abort = new AbortController();
      running.current = abort;
      const before = last.current
        ? asMessages(last.current)
        : (threadId && client.getQueryData(q.thread(threadId).queryKey)?.messages) || [];
      let now = begin(question, before);
      const show = (next: Live) => {
        now = next;
        if (running.current === abort) setLive(next);
      };
      show(now);
      let id = threadId;
      try {
        const events = stream("/v1/agent/chat", {
          method: "POST",
          signal: abort.signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message: question, thread_id: threadId }),
        });
        for await (const { data } of events) {
          const event = JSON.parse(data) as ChatEvent;
          if (event.type === "thread") {
            id = event.thread.id;
            if (id !== threadId) onThread(id);
          } else show(reduce(now, event));
        }
        if (now.state === "running" && !now.error) show({ ...now, error: LOST });
      } catch (error) {
        if (abort.signal.aborted) return;
        show({ ...now, error: error instanceof ApiError ? error.message : LOST });
      }
      show({ ...now, state: now.state === "running" ? "stopped" : now.state });
      void client.invalidateQueries({ queryKey: ["threads"] });
      if (!id || now.error) return;
      // Swap only once the saved copy is here, so nothing flickers.
      const saved = await client
        .fetchQuery({ ...q.thread(id), staleTime: 0 })
        .catch(() => undefined);
      if (saved && running.current === abort) setLive(null);
    },
    [client, threadId, onThread],
  );

  const stop = useCallback(() => {
    running.current?.abort();
    setLive((old) => old && { ...old, state: "stopped" });
    void client.invalidateQueries({ queryKey: ["threads"] });
  }, [client]);
  const clear = useCallback(() => {
    running.current?.abort();
    running.current = null;
    setLive(null);
  }, []);

  return { live, ask, stop, clear };
}

export type Block = { kind: "text"; text: string } | { kind: "list"; items: string[] };

/** Answers are plain text. Only lines that start with a dash become a list. */
export function blocks(text: string): Block[] {
  const out: Block[] = [];
  for (const line of text.split("\n")) {
    const item = /^\s*[-*•]\s+(.*)/.exec(line)?.[1];
    const last = out.at(-1);
    if (item !== undefined) {
      if (last?.kind === "list") last.items.push(item);
      else out.push({ kind: "list", items: [item] });
    } else if (line.trim()) out.push({ kind: "text", text: line.trim() });
  }
  return out;
}
