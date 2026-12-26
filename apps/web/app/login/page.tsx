import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { LandCredits } from "@/components/ui/credits";
import { Logo } from "@/components/ui/logo";
import { LoginForm } from "./form";

export const metadata: Metadata = { title: "Sign in" };

export default function LoginPage() {
  return (
    <main
      data-theme="dark"
      className="text-text isolate grid min-h-dvh content-center justify-items-center gap-6 p-4"
    >
      <Link href="/" className="flex items-center gap-2.5 text-base font-semibold">
        <Logo size={26} /> Veridair
      </Link>
      <div className="glass w-full max-w-sm rounded-lg p-7">
        <Suspense>
          <LoginForm />
        </Suspense>
      </div>
      <LandCredits className="halo max-w-sm text-center text-xs" />
    </main>
  );
}
