"use client";

import { useSyncExternalStore } from "react";
import { IconButton } from "@/components/ui/primitives";

export type Theme = "dark" | "light";
const CHANGED = "veridair:theme";

const subscribe = (notify: () => void) => {
  window.addEventListener(CHANGED, notify);
  return () => window.removeEventListener(CHANGED, notify);
};
const read = (): Theme => (document.documentElement.dataset.theme === "light" ? "light" : "dark");
export const useTheme = () => useSyncExternalStore(subscribe, read, () => "dark" as Theme);

export function ThemeToggle() {
  const theme = useTheme();
  const other = theme === "dark" ? "light" : "dark";
  return (
    <IconButton
      icon={theme === "dark" ? "sun" : "moon"}
      label={`Switch to ${other} theme`}
      onClick={() => {
        document.documentElement.dataset.theme = other;
        localStorage.setItem("veridair.theme", other);
        window.dispatchEvent(new Event(CHANGED));
        // All colours change at once. Dozens of small fades would redraw the page for 150 ms more.
        for (const fade of document.getAnimations())
          if (fade instanceof CSSTransition) fade.finish();
      }}
    />
  );
}
