import type { Metadata } from "next";
import { ButtonLink } from "@/components/ui/primitives";

export const metadata: Metadata = { title: "Page not found" };

export default function NotFound() {
  return (
    <main className="isolate grid min-h-dvh content-center justify-items-center gap-4 p-6 text-center">
      <h1 className="halo text-3xl leading-[1.05] font-light lg:text-4xl">
        This page doesn’t exist
      </h1>
      <p className="halo text-base">The link may be old or mistyped.</p>
      <ButtonLink href="/" variant="primary">
        Go to the start
      </ButtonLink>
    </main>
  );
}
