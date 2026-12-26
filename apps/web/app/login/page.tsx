import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { LandCredits } from "@/components/ui/credits";
import { Logo } from "@/components/ui/logo";
import { Skeleton } from "@/components/ui/primitives";
import { LoginForm } from "./form";

export const metadata: Metadata = { title: "Sign in" };

// The card keeps its top edge and grows downwards: only the browser knows which of the two forms is asked for.
export default function LoginPage() {
  return (
    <main
      data-theme="dark"
      className="text-text isolate grid min-h-dvh grid-rows-[auto_auto_1fr] justify-items-center gap-6 p-4 pt-[max(1rem,50dvh-17.5rem)]"
    >
      <Link href="/" className="flex items-center gap-2.5 text-base font-semibold">
        <Logo size={26} /> Veridair
      </Link>
      <div className="glass w-full max-w-sm rounded-lg p-7">
        <Suspense fallback={<Skeleton className="h-[283px]" />}>
          <LoginForm />
        </Suspense>
      </div>
      <LandCredits className="halo max-w-sm self-end text-center text-xs" />
    </main>
  );
}
