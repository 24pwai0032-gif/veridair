# ADR-013: One real valley behind every page, and data as sculpture

**Status:** accepted, 2026-12-24. Builds on [ADR-010](010-living-sky-and-3d.md), and replaces what it says about decorative hills, about blur, and about which pages have 3D.

## Context

The owner asked for a better-looking design with more real 3D, on all pages. Until now only Overview and the landing page had a 3D view. The other pages were panels on a flat picture of a sky, and the hills were made up.

## Decision

- **One place behind every page.** It is the land around the network, with its true hills, rivers and streets. It stays while pages change, and the camera flies to another part of it. On a sensor's page it flies to the sensor's site.
- **How far you can see is data.** Clean air takes about 1% of the light on every kilometre, and each µg/m³ of PM2.5 takes another 0.3%. So the hills disappear at much the same values as they do outside.
- **The themes are times of day.** Dark is dusk, with lamps along the real streets. Light is a clear morning.
- **Pages about data show it as a sculpture** on a slab of polished glass, in the light of the valley. One idea comes back on them: **the limit is a sheet of glass, and whatever breaks the limit breaks through it.**

| Page | What stands there |
|---|---|
| Landing page | The valley through raw readings, and through a frame of calibrated ones |
| Overview, public page | A column of light at each site. On Overview its height is the PM2.5 average |
| Network | The city's streets from the side, with houses up close and a tube of light at each site |
| Sensors | Jars with the air that each sensor measures |
| Calibration | Every test hour above or below the reference, before and after calibration |
| Drift | The error of each sensor as a ribbon, and its limit |
| Compliance | Every day at every site as a bar, and the limit |
| Classifier lab | The right and wrong answers of both models as bars |
| Reports | Books with the season on the cover. Urdu and Arabic ones open to the other side |

- **The columns of light shine only where the valley is part of the page.** Behind panels they would only distract.
- **Still, nothing exists only in 3D.** Screen readers skip the sculptures, because the same numbers are in the page's tables, charts and lists. Sites in the valley and on the map are real buttons. The keyboard also reaches the ones that the camera has turned away from.
- **Without WebGL, the pages stay as they are.** Chrome on Linux, for example, has none without a graphics card. Each 3D view then keeps its room and says that it can't be shown, and the sites stand in a row where the valley would be. So nothing jumps while a page loads. `e2e/no-3d.spec.ts` checks that on every page, on a laptop and on a phone, with answers that come late, whichever comes first.

How it stays fast:

- The land around Peshawar and Hampton comes with the app, in 236 and 165 KB. `scripts/land.py` packs it, and a web worker unpacks it.
- 3D code loads after the page's own text and numbers.
- Behind panels the valley rests, so the browser blurs it only once. It moves on the landing page and Overview. The sculptures rest too, except for the jars.
- The map on Network leans by 61°. Above 60°, MapLibre fetches larger tiles for the distance: 18 for the first view instead of 50.
- With reduced motion, or without a graphics card, every view is one still picture.
- Without a graphics card, the valley is drawn only where it is part of the page, and panels are plain instead of blurred. Whatever takes the processor long is done in short steps, so a click waits for one step at most.

Measured on 25 December 2026 on a laptop on battery, with the graphics card turned off:

| On Overview | Measured | Limit |
|---|---|---|
| Largest paint | 1.0 s | 2 s |
| Page held up while loading | 50 ms | 200 ms |
| Layout shift | 0 | 0.05 |
| Slowest click on the way through five pages, on two cores, in seven runs | 80 to 192 ms | 200 ms |

## Consequences

- Every page now loads Three.js, 130 KB compressed.
- **Requests to other servers.** For a network somewhere else, the browser fetches the hills from Mapterhorn and the water and streets from OpenFreeMap, which tells them roughly where the network is ([ADR-014](014-any-place-in-the-world.md)). If the hills can't be fetched, the land is flat. No hills are made up. To pack another place with the app, see `PLACES` in `scripts/land.py`.
- The land is open data, so its owners are named at the foot of every page.
- Heights are drawn three times taller than they are, as on most relief maps. Otherwise a valley 76 km wide looks flat.
- axe can't judge text over a picture, so measure its contrast again when the colours of the valley change.
- The camera depends on the layout, so a new breakpoint on a page may need its own view in `views.ts`. The browser tests check that every page fits a laptop, a tablet and a phone, and that no label lies over the text about the picked site. A label without room hides, so a page that loses too many of them needs another view.
- Everything behind the page is measured in `lvh`. A phone's window gets taller when its address bar goes away, and in any other unit the sky and the valley would come apart.
