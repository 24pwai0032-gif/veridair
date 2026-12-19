import type { Metadata } from "next";
import { SensorDetail } from "./detail";

export const metadata: Metadata = { title: "Sensor" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  return <SensorDetail id={(await params).id} />;
}
