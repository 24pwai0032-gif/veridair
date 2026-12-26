import Link from "next/link";
import type { ReactNode } from "react";
import { LandCredits } from "@/components/ui/credits";
import { Logo } from "@/components/ui/logo";

/** The public pages keep the dusk whatever the app's theme is. */
export default function MarketingLayout({ children }: { children: ReactNode }) {
  return (
    <div data-theme="dark" className="text-text isolate flex min-h-dvh flex-col">
      <header className="mx-auto flex w-full max-w-7xl items-center justify-between px-5 py-4">
        <Link href="/" className="flex items-center gap-2.5 font-semibold tracking-tight">
          <Logo /> Veridair
        </Link>
        <Link href="/login" className="hover:bg-surface-2 rounded-full border px-4 py-1.5">
          Sign in
        </Link>
      </header>
      {children}
      <footer className="mx-auto w-full max-w-7xl px-5 text-xs">
        <div className="flex flex-wrap justify-between gap-x-10 gap-y-2 border-t py-6">
          <p>Veridair gives general information about air quality. It isn’t medical advice.</p>
          <LandCredits />
        </div>
      </footer>
    </div>
  );
}
