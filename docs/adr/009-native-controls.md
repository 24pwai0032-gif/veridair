# ADR-009: Native browser controls instead of shadcn/ui and Motion

**Status:** accepted, 2026-12-19

## Context

The spec names shadcn/ui for components and Motion for animation. It also sets hard limits: 200 ms for an interaction, 200 ms of blocking time on load, and full keyboard and screen-reader support.

## Decision

- Dialogs use `<dialog>`, menus use `<select>`, and the calendar uses `<input type="month">` or `<input type="date">`. The browser then handles focus, the Escape key and screen readers, and phones show their own pickers.
- Animations are CSS transitions, switched off when the visitor prefers reduced motion.
- Colours, spacing and type come from the tokens in `apps/web/app/tokens.css` and `globals.css`. [ADR-010](010-living-sky-and-3d.md) replaced the spec's values.

## Consequences

- There is less JavaScript to download and run, which matters most on slow phones.
- Open lists look like the visitor's own system, not exactly like the design.
- A richer control, such as a searchable list, would need a library. Choose one then.
