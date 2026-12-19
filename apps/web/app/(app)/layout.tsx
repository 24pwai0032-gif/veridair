import { Suspense, type ReactNode } from "react";
import { Providers } from "@/components/providers";
import { Shell } from "@/components/shell/shell";

export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <Providers>
      <Suspense>
        <Shell>{children}</Shell>
      </Suspense>
    </Providers>
  );
}
