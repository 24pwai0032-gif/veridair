import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Logo } from "@/components/ui/logo";
import { LoginForm } from "./form";

export const metadata: Metadata = { title: "Sign in" };

export default function LoginPage() {
  return (
    <main className="mx-auto grid min-h-dvh w-full max-w-sm content-center gap-8 p-6">
      <Link
        href="/"
        className="flex items-center gap-2.5 justify-self-start text-base font-semibold"
      >
        <Logo size={26} /> Veridair
      </Link>
      <Suspense>
        <LoginForm />
      </Suspense>
    </main>
  );
}
