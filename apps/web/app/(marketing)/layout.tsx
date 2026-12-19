import Link from "next/link";
import type { ReactNode } from "react";
import { Logo } from "@/components/ui/logo";

/** The public pages are light whatever the app's theme is. */
export default function MarketingLayout({ children }: { children: ReactNode }) {
  return (
    <div data-theme="light" className="bg-bg text-text flex min-h-dvh flex-col">
      <header className="mx-auto flex w-full max-w-6xl items-center justify-between px-5 py-4">
        <Link href="/" className="flex items-center gap-2.5 font-semibold tracking-tight">
          <Logo /> Veridair
        </Link>
        <Link href="/login" className="hover:bg-surface-2 rounded-sm px-3 py-2">
          Sign in
        </Link>
      </header>
      {children}
      <footer className="text-muted mx-auto w-full max-w-6xl px-5 text-xs">
        <p className="border-t py-6">
          Veridair gives general information about air quality. It isn’t medical advice.
        </p>
      </footer>
    </div>
  );
}
