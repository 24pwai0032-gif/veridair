# ADR-010: A living sky and 3D views instead of "scientific calm"

**Status:** accepted, 2026-12-23. Replaces sections 9.1 and 9.2 of the spec, except the rules on category colours and contrast. Parts of it are replaced by [ADR-013](013-the-valley-and-data-in-3d.md).

## Context

The spec asks for a quiet dashboard in dark grey and teal. It worked, but it looked like many other dashboards and said nothing about air. The owner asked for a new look, based on full-screen weather apps, with real 3D.

The spec's limits still hold: 200 ms for an interaction, 200 ms of blocking time on load, AA contrast, reduced motion, and phones 375 px wide.

## Decision

- **The sky is data.** Every page sits on a drawn sky. Its dust follows a measured value: PM2.5 at the site shown on Overview, and the dustiest sensor elsewhere. 75 µg/m³ and above fills the sky. The public page has categories but no values, so there the sky follows the worst category.
- **3D shows the network.** On Overview, each site is a glass column whose height is its 24-hour PM2.5 average. Sites keep their true positions relative to each other. The hills are decorative, and the page says so.
- **3D explains the product.** On the landing page, scattered readings pass through the logo's brackets and leave as one line with its range. This is an illustration, not data.
- **Nothing exists only in 3D.** Each column's label is a real button, so it works from the keyboard. Without WebGL the same labels appear as a plain list.
- **The street map moved** from Overview to Network, which is the page about where sensors are.
- **One typeface,** Hanken Grotesk, with large light figures. Colours are in `apps/web/app/tokens.css`. Dark is a storm at night, and light is an overcast day.

How it stays fast:

- The sky is drawn in a web worker at a low resolution, 20 times a second. It starts after the page has loaded.
- 3D scenes wait for the sky, because the first use of WebGL on a page is the slow one. Their shaders compile in the background. They stop drawing when they are off screen.
- Without a graphics card, or when the visitor prefers reduced motion, the sky and the 3D views are single still pictures.
- Without a graphics card, those pictures redraw only after a click has been shown and there was time for the next one. On a computer with two processor cores a redraw held up that next click.
- When Overview's data arrives, the lists at the bottom follow in small steps, and the browser has already loaded its language data for numbers. Doing everything at once held up slow computers.
- The sky doesn't wait for that data. We tried it: loading got no smoother, and the sky and the 3D view came 0.2 s later for everyone.
- Panels have no blur behind them. Only the bars that content scrolls under do, and those are plain without a graphics card.
- The 3D view fades out at its edges in its own shader, because CSS masks are slow to draw.
- Switching theme changes every colour at once. When each button and link faded by itself, the page was redrawn about twice as many times.

## Consequences

- Three.js adds 130 KB (compressed) to Overview and the landing page. Other pages don't download it.
- On GitHub's test machine, with two processor cores and no graphics card, the slowest click of a visit took 56 ms in the middle of 21 runs and 96 ms at worst (2026-12-23). The old design took 120 ms and 224 ms on the same machine.
- axe can't judge text over a picture. When the sky's colours change, measure the contrast again. On 2026-12-23, 1,955 pieces of text on 9 pages were measured, and all met AA.
- Round corners that cut off their content are slow to draw the first time. In dialogs an inner box scrolls instead.
- Graphics drivers restart, for example when a laptop wakes up, and everything drawn is lost. The sky then starts again on a new canvas, because asking for the old one back from a worker sometimes crashed the page in tests.
- PDF reports keep their own plain style, because they are printed.
