import type { Metadata } from "next";
import { Providers } from "@/components/providers";
import { PublicStatus } from "./view";

export const metadata: Metadata = {
  title: "Air quality now",
  description: "Current air quality at each site, with the official category.",
};
export default async function Page({ params }: { params: Promise<{ slug: string }> }) {
  return (
    <Providers>
      <PublicStatus slug={(await params).slug} />
    </Providers>
  );
}
