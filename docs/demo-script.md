# Demo video script (3 minutes)

The first scenes use live sensors. The rest use the simulated network, because it has a sensor that drifts.

**Before recording:**

- **With Docker,** load both kinds of network, as the README describes. Load the simulated one again if it's older than a day, so its dates are fresh.
- **Without Docker,** record in two parts. Start `live.cmd` for the first scenes. Then close it and run `./tasks.ps1 offline` for the rest.
- Sign in, choose the dark theme, and set the period to "Last 30 days". Your numbers will differ from the ones here, so read them off the screen.

| Time | Show | Say |
|---|---|---|
| 0:00 | Landing page | "Cheap air-quality sensors are everywhere now. The trouble is trust. They read too high or too low, they get worse with age, and every country puts the numbers into different categories. Veridair is the layer that tells you which readings you can believe." |
| 0:20 | Peshawar, live: Overview. Drag the 3D view a little, then point at the time of the last reading and at the note at the bottom | "This is Peshawar's air right now, from public low-cost sensors. This is the real valley, each column of light is a site, and taller means dustier air. Even how far you can see follows the measurement. A new reading arrives every 15 minutes. But the city has no official monitor, so nobody can say how far off these sensors are. A normal dashboard would hide that." |
| 0:45 | Hampton, live: Calibration, CAPABLE1. Move between the two charts | "These four cheap sensors stand beside an official monitor in Virginia. To calibrate one, three models compete, and the winner is tested on later hours it has never seen. The error falls by almost half. Every value also gets a range that should hold the true value 90% of the time. And when a simple line would have done better, Veridair says so." |
| 1:15 | Simulated network: Drift, Ring road PM-02 | "Calibrations don't last. This one is simulated, to show what happens. The sensor was fine until early December, then its error climbed over the alert line. It was reading about 26% too low when the alert came, and it has got worse since. Being wrong in one direction points to the sensor, not the weather." |
| 1:35 | Compliance. Point at "Possible range" and "Based on". Switch the standard from US EPA to WHO | "How many days were over the limit? For a calibrated sensor you get a lowest and highest possible count. For an uncalibrated one we say 'unknown'. Change the standard, and the same data is judged by WHO's stricter limit." |
| 2:00 | Agent. Click the question about Campus PM-01, then open a step | "You can also just ask. Each step shows what was looked up, and every number in the answer is checked against that data before you see it." |
| 2:20 | Reports. Open last month's report, then one in Urdu | "Each month there's a PDF report, in English, Urdu, Arabic or Spanish." |
| 2:35 | Status page on a phone, in Urdu | "The public gets a page with no sign-in: the category now, and the US EPA's advice for children, older people and others at risk." |
| 2:50 | Landing page | "Veridair still needs some reference data, and it can't replace a reference station. It makes the cheap sensors around one worth trusting." |

**If you use the built-in scripted agent,** say "a scripted assistant" at 2:00. It isn't a language model.
