import Link from "next/link";
import type { ReactNode } from "react";
import { Sky } from "@/components/sky/sky";
import { Logo } from "@/components/ui/logo";

/** The public pages keep the storm sky whatever the app's theme is. */
export default function MarketingLayout({ children }: { children: ReactNode }) {
  return (
    <div data-theme="dark" className="text-text isolate flex min-h-dvh flex-col">
      <Sky theme="dark" />
      <header className="mx-auto flex w-full max-w-6xl items-center justify-between px-5 py-4">
        <Link href="/" className="flex items-center gap-2.5 font-semibold tracking-tight">
          <Logo /> Veridair
        </Link>
        <Link href="/login" className="hover:bg-surface-2 rounded-full border px-4 py-1.5">
          Sign in
        </Link>
      </header>
      {children}
      <footer className="mx-auto w-full max-w-6xl px-5 text-xs">
        <p className="border-t py-6">
          Veridair gives general information about air quality. It isn’t medical advice.
        </p>
      </footer>
    </div>
  );
}
