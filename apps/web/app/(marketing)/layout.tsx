import Link from "next/link";
import type { ReactNode } from "react";
import { Door } from "@/components/marketing/door";
import { LandCredits } from "@/components/ui/credits";
import { Logo } from "@/components/ui/logo";

/**
 * The public pages keep the dusk whatever the app's theme is. Header and footer lie above the
 * columns of the valley, which can be clicked and dragged.
 */
export default function MarketingLayout({ children }: { children: ReactNode }) {
  return (
    <div data-theme="dark" className="text-text isolate flex min-h-dvh flex-col">
      <header className="relative z-1 mx-auto flex w-full max-w-7xl items-center justify-between px-5 py-4">
        <Link href="/" className="flex items-center gap-2.5 font-semibold tracking-tight">
          <Logo /> Veridair
        </Link>
        <nav aria-label="Main" className="flex items-center gap-1 sm:gap-3">
          <Link href="/world" className="hover:bg-surface-2 rounded-full px-4 py-1.5">
            World
          </Link>
          <Door />
        </nav>
      </header>
      {children}
      <footer className="relative z-1 mx-auto w-full max-w-7xl px-5 text-xs">
        <div className="flex flex-wrap justify-between gap-x-10 gap-y-2 border-t py-6">
          <p>Veridair gives general information about air quality. It isn’t medical advice.</p>
          <LandCredits />
        </div>
      </footer>
    </div>
  );
}
