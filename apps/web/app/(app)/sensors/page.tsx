import type { Metadata } from "next";
import { Sensors } from "./sensors";

export const metadata: Metadata = { title: "Sensors" };
export default function Page() {
  return <Sensors />;
}
