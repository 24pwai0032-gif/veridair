# ADR-012: What real air changed in cleaning, calibration and drift alerts

**Status:** accepted, 2026-12-23. For PM2.5 and PM10 it replaces the fixed threshold of ADR-006.

## Context

Our methods were built on UCI's data and a simulated network. Live data (ADR-011) broke five of them:

1. **The hours didn't match.** AirGradient's map takes official monitors from OpenAQ, which [names an hour by its end](https://docs.openaq.org/using-the-api/dates-datetimes). Everything else in Veridair names it by its start. So a sensor's 3 o'clock was compared with the monitor's 2 o'clock, and nothing complained.
2. **Real pollution was thrown away.** Any outlier that lasted one hour was treated as a sensor fault and left out of the averages. In real air it is usually the top of a peak.
3. **The dirtiest days were hidden.** The models are mostly trees, and trees can't go above the highest value they were trained on. In a five-day episode in Hampton in July (up to 102 µg/m³) their error was 27 µg/m³, because every value stopped near the clean-air maximum.
4. **Ranges had one width.** It was too wide on clean days and too narrow on dirty ones.
5. **Dirty weeks looked like broken sensors.** The alert threshold was fixed, but a healthy particle sensor errs more in dirty air. ADR-006 had seen this in simulations and left it open until there was real data.

## Decision

### Clocks are checked before every calibration

The connector moves the map's official monitors to the start of the hour. That lowered the test error in Hampton from about 1.7 to 1.5 µg/m³.

Every calibration, also from an uploaded file, now starts with a check. Side by side, two instruments see the air change in the same hour. If the hour-to-hour changes match far better after a shift of up to 14 hours, the calibration stops, and says by how many hours the two differ. "Far better" means a rank correlation that is higher by 0.2. The check gave the right answer for all 35 pairs we know: UCI, simulated and Hampton.

It is needed for the map too. We compared 28 monitors in ten parts of the world with a sensor near each. 22 ran one hour late, as expected, but a few providers name their hours differently.

### A fault towers over the hours beside it

A lone outlier counts as a fault only when it is more than 3 times both neighbouring hours. A gap beside a fault is never filled from the faulty value.

| | Peshawar | Hampton |
|---|---|---|
| Real hours left out, old rule | 96 | 36 |
| Real hours left out, new rule | 0 | 0 |
| Days whose average was too low because of it | 85, by up to 14% | 34, by up to 13% |

An unusual real hour was at most 2.5 times its neighbours. In Hampton another sensor peaked in 47% of those hours, against 7% normally, and a fault in one sensor doesn't do that. All 327 faults in 16 simulated networks are still found, and no sound hour is mistaken for one.

### Past what it has learned, a calibration follows the sensor

The learned range leaves out the 24 highest and 24 lowest hours of the training data. Past it, the last correction is kept, and the result moves with the sensor's signal. The slope is how fast the reference rose with the signal in the dirtier half of the training hours. The error range widens by 35% of that extra, which is the slope error EPA accepts for PM2.5 sensors.

RMSE in µg/m³. In brackets, when 72 hours are left out instead of 24:

| Past the learned range | Hampton, July episode | Simulation |
|---|---|---|
| Trees alone | 27.1 | 1.70 |
| One for one with the signal | 3.7 (2.3) | 1.91 |
| In proportion to the signal | 3.4 (8.2) | 1.59 |
| **With the learned slope** | **3.7 (4.2)** | **1.63** |
| *The sensor without calibration* | *4.6* | *12.9* |

"One for one" suits Hampton, where the sensors already carry EPA's correction. But it is worse than the trees alone for a sensor that reads 35% too high, as in the simulation, and it means nothing for a sensor that reports volts. "In proportion" depends too much on where the range ends. The learned slope is never far behind and works for every kind of signal.

**Below the learned range, only particle sensors are followed.** In clean air they count nothing, so a lower reading means cleaner air. The zero of a gas sensor wanders. In UCI's winter the real NO₂ rose from 95 to 142 µg/m³ on average, but the sensor's signal fell, in 48% of the hours below everything it had learned. Following it down raised the test error from 59 to 69 µg/m³. For the simulated PM2.5 sensor, following it down lowered the error from 1.81 to 1.56.

A sensor's calibration card shows the learned range, and says that errors are larger above it.

### The range grows with the pollution, for particles only

For PM2.5 and PM10, the width is a share of the result, and never less than at the usual level.

| Aim: 90% inside | Hampton, one width | Hampton, growing | Simulation, one width | Simulation, growing |
|---|---|---|---|---|
| True values inside | 88% | 93% | 90% | 91% |
| In the dirtiest tenth of hours | 81% | 99% | 67% | 84% |
| Average miss from 90%, in points | 11.6 | 3.4 | 4.6 | 3.0 |
| Typical width, µg/m³ | 6.7 | 5.0 | 4.7 | 3.8 |

For the gas sensors in the UCI data it made the average miss larger (CO 8.6 to 10.5 points, NO₂ 8.3 to 11.8), so gases keep one width. EPA draws the same line: its error target for PM2.5 may be a share of the level, and for CO and NO₂ it is a fixed number.

### The drift limit rises in dirty weeks, for particles only

The threshold is still 1.5 times the validation error, for three days. When the week's air is dirtier than the air of the validation period, the threshold rises in the same proportion. It never falls.

| 16 simulated networks | Fixed | Rising |
|---|---|---|
| Healthy sensors flagged | 6 of 16 | 2 of 16 |
| Fading sensors caught | 16 of 16 | 16 of 16 |
| Average delay | | 0.2 days |

In Hampton neither limit raised an alert. But after one dirty evening in December the error came within 1 to 8% of the fixed limit. It stayed 16 to 22% below the rising one.

## Consequences

- One bad evening stays in the 7-day error for a week, so it can still raise an alert by itself. Look at this again if real networks show it.
- The slope past the learned range is an estimate. In the July episode it was 20% better than no calibration, not more.
- A sensor that fades during a long dirty spell is caught later than before.
- The evidence for real air comes from one place with four sensors of one brand. Repeat these comparisons when a second place with a reference has been added.
- Calibrations saved before this change can't be loaded. Train them again.

## Alternatives

- **Moving the reference by itself** when the clocks differ. It would work for a calibration, but drift, charts and limits would need the same shift, and a wrong time zone in a file is better corrected in the file.
- **Only linear models.** They extend past their data by themselves. In Hampton, a line with one signal was as good as the trees in one of four test periods (1.7 against 1.8 µg/m³) and far worse in the others (2.4 to 8.9 against 1.3 to 3.2). For the UCI gases, the linear model's validation error was a third larger (CO 34%, NO₂ 35%). So both kinds compete for every sensor.
- **Leaving dirty weeks out of the drift check.** Then a sensor could fail unseen in the weeks that matter most.
