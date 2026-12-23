# ADR-006: Keep the fixed drift rule, and show which way the sensor is off

**Status:** accepted, 2026-12-19. For PM2.5 and PM10, [ADR-012](012-calibration-in-real-air.md) replaces the fixed threshold with one that rises in dirty weeks.

## Context

The spec raises an error-drift alert when the 7-day RMSE against a reference stays above 1.5 times the validation RMSE for three days. Sensor error grows with concentration, so a polluted week can trip the rule even when the sensor is healthy.

We measured this on simulated networks, with 8 random seeds and 2 healthy sensors in each:

| Calibration history | Healthy sensors flagged | Fading sensors caught |
|---|---|---|
| About 106 days | 4 of 16 | 8 of 8 |
| 126 days | 1 of 16 | 8 of 8 |

In the shorter runs, 3 of the 8 fading sensors were also flagged once before they began to fade.

In a separate run of 10 seeds, a threshold that rises with concentration cut false alarms from 9 of 20 to 6 of 20. That is too small a gain, on too little evidence, to replace the rule.

## Decision

- Keep the spec's rule.
- Store the average offset (`bias`) and the average reference level with each event. A fading sensor reads steadily low: 3 to 8 µg/m³ in these runs. In a polluted week the offset stayed within 2.
- Show the offset next to every alert, so the operator can tell the two apart.

## Consequences

- Operators should expect some alerts during pollution episodes, and more when the calibration history is short.
- These figures come from simulated data. Repeat the comparison once a real network has run for a few months, and look at the rising threshold again then.
