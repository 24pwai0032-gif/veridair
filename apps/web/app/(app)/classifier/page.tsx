import type { Metadata } from "next";
import { ClassifierPage } from "./view";

export const metadata: Metadata = { title: "Classifier lab" };
export default function Page() {
  return <ClassifierPage />;
}
