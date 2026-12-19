import type { Metadata } from "next";
import { ReportsPage } from "./view";

export const metadata: Metadata = { title: "Reports" };
export default function Page() {
  return <ReportsPage />;
}
