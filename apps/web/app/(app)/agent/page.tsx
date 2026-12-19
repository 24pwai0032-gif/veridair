import type { Metadata } from "next";
import { AgentPage } from "./view";

export const metadata: Metadata = { title: "Agent" };
export default function Page() {
  return <AgentPage />;
}
