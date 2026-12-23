"use client";

import type { ReactNode } from "react";
import { Badge, cx } from "@/components/ui/primitives";
import { day, number, percent, unitLabel } from "@/lib/format";
import type { Calibration } from "@/lib/queries";

const CHECKS: Record<string, string> = {
  slope: "Slope",
  intercept: "Offset",
  r2: "R²",
  rmse: "RMSE",
};
const FEATURES: Record<string, string> = {
  temp_c: "Temperature",
  rh_pct: "Humidity",
  hour_sin: "Time of day",
  hour_cos: "Time of day",
  dow_sin: "Day of week",
  dow_cos: "Day of week",
};

export function Change({ before, after }: { before: number; after: number }) {
  const change = 1 - after / before;
  return (
    <span className={cx("num", change >= 0 ? "text-success" : "text-danger")}>
      {percent(Math.abs(change))} {change >= 0 ? "lower" : "higher"}
    </span>
  );
}

function Stat({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-muted text-xs">{label}</dt>
      <dd className="mt-0.5">{children}</dd>
    </div>
  );
}

export function CalibrationCard({ calibration }: { calibration: Calibration }) {
  const card = calibration.model_card;
  const { metrics, baseline_metrics: baseline, uncertainty, epa_targets: epa } = card;
  const own = card.sensor_metrics;
  const aim = uncertainty.target ?? 0.9;
  const coverage = uncertainty.coverage ?? 0;
  return (
    <div className="grid gap-5">
      <dl className="grid grid-cols-2 gap-4">
        <Stat label="Method">{card.algorithm}</Stat>
        <Stat label="Calibrated against">{card.reference}</Stat>
        <Stat label="Typical error (RMSE)">
          <span className="num">{number(metrics.rmse)}</span>{" "}
          <span className="text-muted text-xs">{unitLabel(card.unit)}</span>
        </Stat>
        {own && (
          <Stat label="Error against the sensor’s own values">
            <Change before={own.rmse ?? 0} after={metrics.rmse ?? 0} />
          </Stat>
        )}
        <Stat label="Error against a simple linear fit">
          <Change before={baseline.rmse ?? 0} after={metrics.rmse ?? 0} />
        </Stat>
        <Stat label="R²">
          <span className="num">{number(metrics.r2)}</span>
        </Stat>
        <Stat label={`Range held the true value (aim ${percent(aim)})`}>
          <span className={cx("num", aim - coverage > 0.05 && "text-warning")}>
            {percent(coverage)}
          </span>
        </Stat>
        <Stat label="Trained on">
          {calibration.trained_from && calibration.trained_to
            ? `${day(calibration.trained_from)} to ${day(calibration.trained_to)}`
            : "–"}
        </Stat>
        <Stat label="Tested on">
          <span className="num">{card.hours.test?.toLocaleString("en")}</span> later hours
        </Stat>
      </dl>
      {own && card.learned_range && (
        <p className="text-muted text-xs">
          It learned from readings between{" "}
          <span className="num text-text">{number(card.learned_range[0])}</span> and{" "}
          <span className="num text-text">{number(card.learned_range[1])}</span>{" "}
          {unitLabel(card.unit)}. Above them it follows the sensor’s own changes, and its errors are
          larger.
        </p>
      )}

      <section>
        <h3 className="mb-2 text-xs font-medium">What the model relies on</h3>
        <Importance features={card.top_features} unit={unitLabel(card.unit)} />
      </section>

      {epa ? (
        <section>
          <h3 className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs font-medium">
            <a
              href={epa.source_url}
              target="_blank"
              rel="noreferrer"
              className="underline decoration-dotted underline-offset-2"
            >
              EPA performance targets
            </a>
            <Badge tone={epa.passed ? "success" : "warning"} icon={epa.passed ? "check" : "alert"}>
              {epa.passed ? "All met" : "Not all met"}
            </Badge>
          </h3>
          <ul className="grid gap-1">
            {Object.entries(epa.checks).map(([key, check]) => (
              <li key={key} className="flex items-center justify-between text-xs">
                <span className="text-muted">{CHECKS[key] ?? key}</span>
                <span className="flex items-center gap-3">
                  <span className="num">{number(check.value)}</span>
                  <Badge tone={check.passed ? "success" : "warning"}>
                    {check.passed ? "Met" : "Missed"}
                  </Badge>
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : (
        <p className="text-muted text-xs">
          EPA performance targets don’t apply here: EPA has none for this pollutant, or there were
          too few test days.
        </p>
      )}
    </div>
  );
}

/** Average effect of each input on the calibrated value (SHAP), in the calibrated unit. */
function Importance({ features, unit }: { features: Record<string, number>; unit: string }) {
  const totals = new Map<string, number>();
  for (const [name, value] of Object.entries(features)) {
    const label = FEATURES[name] ?? name;
    totals.set(label, (totals.get(label) ?? 0) + value);
  }
  const rows = [...totals].sort((a, b) => b[1] - a[1]).slice(0, 6);
  const top = rows[0]?.[1] || 1;
  return (
    <>
      <ul className="grid gap-1.5">
        {rows.map(([name, value]) => (
          <li
            key={name}
            className="grid grid-cols-[minmax(0,1fr)_40%_3.2rem] items-center gap-2 text-xs"
          >
            <span className="truncate" title={name}>
              {name}
            </span>
            <span className="bg-surface-2 h-2 rounded-r-[4px]">
              <span
                className="bg-calibrated block h-full rounded-r-[4px]"
                style={{ width: `${(100 * value) / top}%` }}
              />
            </span>
            <span className="num text-muted text-right">{number(value)}</span>
          </li>
        ))}
      </ul>
      <p className="text-muted mt-2 text-xs">Average effect on the result, in {unit}.</p>
    </>
  );
}
