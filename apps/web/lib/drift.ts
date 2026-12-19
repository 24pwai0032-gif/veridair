import { percent } from "./format";
import type { DriftEvent } from "./queries";

/** What an alert means for the person looking after the sensor (see ADR-006). */
export function explainDrift(event: Pick<DriftEvent, "kind" | "details">): string {
  if (event.kind === "input_drift")
    return "The signals no longer look like the training data. It could be a fault or a change of season.";
  const { bias, reference_mean: level } = event.details;
  if (bias == null || !level) return "The error is well above what it was at calibration.";
  const share = Math.abs(bias) / level;
  if (share < 0.1)
    return "The error is high but not in one direction, so unusual pollution or weather is more likely than a fault.";
  // Measured when the alert was raised. A failing sensor has often moved further since.
  return `When this was raised, it read about ${percent(share)} too ${bias < 0 ? "low" : "high"}. That points to the sensor itself.`;
}
