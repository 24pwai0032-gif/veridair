"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Answer, Question } from "@/components/agent/answer";
import { Icon, type IconName } from "@/components/ui/icons";
import {
  Button,
  ConfirmDelete,
  cx,
  Failure,
  IconButton,
  PageHeader,
  Skeleton,
} from "@/components/ui/primitives";
import { Tilt } from "@/components/ui/tilt";
import { toastError } from "@/components/ui/toast";
import { api, unwrap } from "@/lib/api/client";
import { useChat, type Message } from "@/lib/chat";
import { day } from "@/lib/format";
import { q, type Sensor } from "@/lib/queries";
import SUGGESTED from "@/lib/questions.json";
import { useScope } from "@/lib/scope";

const EXAMPLE = "Campus PM-01";
/** What each question of questions.json is about. The last two wait for the name of a sensor. */
const ABOUT: IconName[] = ["drift", "compliance", "info", "calibration", "sensors"];

/** Questions about one sensor name a calibrated one of this network, or any if there is none. */
function suggestionsFor(sensors: Sensor[] = []) {
  const names = [...sensors]
    .sort((a, b) => Number(Boolean(b.calibration_id)) - Number(Boolean(a.calibration_id)))
    .map((s) => s.name);
  const name = names.includes(EXAMPLE) ? EXAMPLE : names[0];
  return SUGGESTED.flatMap((text, i) => {
    const question = name ? text.replace(EXAMPLE, name) : text;
    return question.includes(EXAMPLE) && !name ? [] : [{ question, icon: ABOUT[i] ?? "agent" }];
  });
}

export function AgentPage() {
  const { params, set } = useScope();
  const threadId = params.get("thread");
  const open = useCallback((id: string | null) => set({ thread: id, ask: null }), [set]);
  const { live, ask, stop, clear } = useChat(threadId, open);
  const saved = useQuery({ ...q.thread(threadId ?? ""), enabled: Boolean(threadId) && !live });
  const sensors = useQuery(q.sensors(useScope().standard));
  const messages = live ? live.before : threadId ? (saved.data?.messages ?? []) : [];
  const busy = live?.state === "running";
  const end = useRef<HTMLDivElement>(null);

  // Bring the new question to the top once. The answer then grows below it without moving the page.
  const asked = live?.question;
  useEffect(() => {
    if (asked) end.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [asked]);

  const suggestions = suggestionsFor(sensors.data);
  const fresh = !live && !threadId;

  return (
    <div className="grid items-start gap-x-8 gap-y-6 lg:grid-cols-[minmax(0,1fr)_240px]">
      <div className="grid min-w-0 gap-6">
        <PageHeader
          title="Agent"
          lead="Ask about your network. Each number in an answer is checked against the data that was looked up."
        />
        {saved.error && !live && <Failure error={saved.error} />}
        {threadId && saved.isPending && !live && <Skeleton className="h-40" />}
        <Conversation messages={messages} />
        {live && (
          <section ref={end} className={cx(TURN, "scroll-mt-32")} aria-label="Your question">
            <Question text={live.question} />
            <Answer {...live} />
          </section>
        )}
        <p role="status" className="sr-only">
          {busy ? "Working on an answer" : live ? "The answer is finished" : ""}
        </p>
        <Composer
          key={params.get("ask") ?? ""}
          draft={params.get("ask") ?? ""}
          busy={busy}
          onAsk={(question) => void ask(question)}
          onStop={stop}
          label={fresh ? "Ask a question" : "Ask a follow-up question"}
        />
        {fresh && (
          <div>
            <h2 className="halo px-1 text-base font-medium">You could ask</h2>
            <ul className="mt-3 grid gap-4 sm:grid-cols-2 xl:grid-cols-6 xl:*:col-span-2 xl:*:nth-[n+4]:col-span-3">
              {suggestions.map(({ question, icon }) => (
                <li key={question} className="grid">
                  <Tilt className="glass group grid rounded-md">
                    <button
                      type="button"
                      onClick={() => void ask(question)}
                      className="relative z-1 grid grid-cols-[1fr_auto] items-end gap-x-3 gap-y-5 rounded-md p-5 text-left sm:min-h-40"
                    >
                      <Icon name={icon} size={26} className="text-link col-span-full self-start" />
                      <span className="text-base leading-snug text-balance">{question}</span>
                      <Icon
                        name="arrow"
                        size={18}
                        className="mb-1 transition-transform duration-200 group-hover:translate-x-1"
                      />
                    </button>
                  </Tilt>
                </li>
              ))}
              {sensors.isPending &&
                SUGGESTED.slice(suggestions.length).map((question) => (
                  <li key={question} aria-hidden className="skeleton min-h-32 sm:min-h-40" />
                ))}
            </ul>
          </div>
        )}
      </div>
      <History current={threadId} onNew={clear} />
    </div>
  );
}

/** A question with its answer. */
const TURN = "glass min-w-0 rounded-md p-4 md:p-6";

function Conversation({ messages }: { messages: Message[] }) {
  const turns: { question: Message; answer?: Message }[] = [];
  for (const message of messages) {
    if (message.role === "user") turns.push({ question: message });
    else if (turns.length) turns.at(-1)!.answer = message;
  }
  return turns.map(({ question, answer }) => (
    <section key={question.id} className={TURN} aria-label="Earlier question">
      <Question text={question.text} />
      {answer ? (
        <Answer {...answer} />
      ) : (
        <p className="text-muted mt-2 text-sm">This question has no answer. Ask it again.</p>
      )}
    </section>
  ));
}

function Composer({
  draft,
  busy,
  label,
  onAsk,
  onStop,
}: {
  draft: string;
  busy: boolean;
  label: string;
  onAsk: (question: string) => void;
  onStop: () => void;
}) {
  const [text, setText] = useState(draft);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (draft) box.current?.focus();
  }, [draft]);

  function send() {
    const question = text.trim();
    if (!question || busy) return;
    setText("");
    onAsk(question);
  }
  function onKeyDown(event: KeyboardEvent) {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      send();
    }
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
      className="glass focus-within:border-link grid rounded-md p-2 transition-colors duration-150"
    >
      <textarea
        ref={box}
        rows={2}
        maxLength={2000}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={onKeyDown}
        aria-label={label}
        placeholder={label}
        className="placeholder:text-muted field-sizing-content max-h-60 min-h-16 w-full resize-none bg-transparent px-3 pt-2.5 text-[15px] outline-none"
      />
      <div className="flex items-center justify-between gap-3 px-2 pb-2">
        <p className="text-muted pl-1 text-xs">
          Check important answers on the page they come from.
        </p>
        {busy ? (
          <Button icon="pause" onClick={onStop}>
            Stop
          </Button>
        ) : (
          <Button type="submit" variant="primary" disabled={!text.trim()}>
            Ask
          </Button>
        )}
      </div>
    </form>
  );
}

function History({ current, onNew }: { current: string | null; onNew: () => void }) {
  const { href, set } = useScope();
  const [doomed, setDoomed] = useState<string | null>(null);
  const threads = useQuery(q.threads());
  const client = useQueryClient();
  const remove = useMutation({
    mutationFn: (id: string) =>
      unwrap(api.DELETE("/v1/agent/threads/{thread_id}", { params: { path: { thread_id: id } } })),
    onSuccess: (_, id) => {
      void client.invalidateQueries({ queryKey: ["threads"] });
      if (id === current) {
        onNew();
        set({ thread: null });
      }
    },
    onError: toastError,
  });
  return (
    <aside aria-label="Conversations" className="glass min-w-0 rounded-md p-4 lg:sticky lg:top-24">
      <div className="flex min-h-9 items-center justify-between gap-2">
        <h2 className="text-sm font-medium">Conversations</h2>
        {current && (
          <Link
            href={href("/agent")}
            onClick={onNew}
            className="text-link inline-flex min-h-9 items-center gap-1 text-sm"
          >
            <Icon name="plus" size={15} /> New
          </Link>
        )}
      </div>
      {threads.error ? (
        <Failure error={threads.error} retry={() => void threads.refetch()} />
      ) : threads.data?.length ? (
        <ul className="mt-1 max-h-[60vh] overflow-y-auto">
          {threads.data.map((t) => (
            <li
              key={t.id}
              className={cx(
                "group flex items-center rounded-sm",
                t.id === current ? "bg-surface-2" : "hover:bg-surface-2",
              )}
            >
              <Link
                href={href(`/agent?thread=${t.id}`)}
                onClick={onNew}
                aria-current={t.id === current ? "page" : undefined}
                className="min-w-0 flex-1 px-2 py-1.5"
              >
                <span className="block truncate">{t.title}</span>
                <span className="text-muted block text-xs">{day(t.created_at)}</span>
              </Link>
              <IconButton
                icon="close"
                label={`Delete “${t.title}”`}
                disabled={remove.isPending}
                onClick={() => setDoomed(t.id)}
              />
            </li>
          ))}
        </ul>
      ) : threads.data ? (
        <p className="text-muted mt-1 text-xs">
          Your questions are kept here. Only you can see them.
        </p>
      ) : (
        <Skeleton className="mt-2 h-24" />
      )}
      <ConfirmDelete
        title={doomed && "Delete this conversation?"}
        onClose={() => setDoomed(null)}
        onDelete={() => doomed && remove.mutate(doomed)}
      >
        Its questions and answers are removed for good.
      </ConfirmDelete>
    </aside>
  );
}
