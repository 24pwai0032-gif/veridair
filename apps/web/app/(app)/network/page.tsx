import type { Metadata } from "next";
import { NetworkPage } from "./view";

export const metadata: Metadata = { title: "Network" };
export default function Page() {
  return <NetworkPage />;
}
