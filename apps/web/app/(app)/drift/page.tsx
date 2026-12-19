import type { Metadata } from "next";
import { DriftPage } from "./view";

export const metadata: Metadata = { title: "Drift" };
export default function Page() {
  return <DriftPage />;
}
