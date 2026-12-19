import type { Metadata } from "next";
import { CompliancePage } from "./view";

export const metadata: Metadata = { title: "Compliance" };
export default function Page() {
  return <CompliancePage />;
}
