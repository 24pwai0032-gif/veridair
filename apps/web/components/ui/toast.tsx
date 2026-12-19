"use client";

import { useSyncExternalStore } from "react";
import { Icon } from "./icons";

type Toast = { id: number; tone: "success" | "danger"; text: string };
let toasts: Toast[] = [];
let next = 1;
const listeners = new Set<() => void>();
const publish = (update: Toast[]) => {
  toasts = update;
  listeners.forEach((notify) => notify());
};
const dismiss = (id: number) => publish(toasts.filter((t) => t.id !== id));

export function toast(text: string, tone: Toast["tone"] = "success") {
  const id = next++;
  publish([...toasts.slice(-2), { id, tone, text }]);
  setTimeout(() => dismiss(id), tone === "danger" ? 8000 : 4000);
}
export const toastError = (error: Error) => toast(error.message, "danger");

const subscribe = (notify: () => void) => {
  listeners.add(notify);
  return () => listeners.delete(notify);
};
const EMPTY: Toast[] = [];

export function Toaster() {
  const items = useSyncExternalStore(
    subscribe,
    () => toasts,
    () => EMPTY,
  );
  return (
    <div
      role="status"
      className="pointer-events-none fixed inset-x-4 bottom-20 z-50 grid justify-items-center gap-2 sm:right-6 sm:bottom-6 sm:left-auto sm:justify-items-end"
    >
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          onClick={() => dismiss(item.id)}
          className="bg-surface-2 pointer-events-auto flex max-w-sm animate-[rise_180ms_var(--ease-out)] items-start gap-2 rounded-md border px-3 py-2.5 text-left text-sm shadow-lg"
        >
          <Icon
            name={item.tone === "danger" ? "alert" : "check"}
            size={16}
            className={item.tone === "danger" ? "text-danger mt-0.5" : "text-success mt-0.5"}
          />
          {item.text}
        </button>
      ))}
    </div>
  );
}
