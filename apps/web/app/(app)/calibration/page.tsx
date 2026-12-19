import type { Metadata } from "next";
import { CalibrationPage } from "./view";

export const metadata: Metadata = { title: "Calibration" };
export default function Page() {
  return <CalibrationPage />;
}
