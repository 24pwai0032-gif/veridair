import type { View } from "./world-scene";

type Setting = {
  view: View;
  /** Whether the picture keeps moving. Behind panels it rests, which keeps their blur cheap. */
  live: boolean;
  /** The camera goes to the picked site. */
  follow: boolean;
  /** Where the valley is part of the page, and not only behind it. */
  main: boolean;
  /** The public pages keep the dusk whatever the app's theme is. */
  dusk: boolean;
  /** Pages from before signing in, and unknown ones, show the valley without any sites. */
  bare: boolean;
};

// The columns of light only shine where they are part of the page.
const SAME = { turn: 0, near: 1, glow: 0, left: 0 };
const WIDE: View = { ...SAME, horizon: 0.35, x: 0.64, y: 0.63, room: 0.5 };
const SLIM: View = { ...SAME, horizon: 0.24, x: 0.5, y: 0.5, room: 0.72 };

/** On a tablet the menu takes the left quarter of the window. */
const BESIDE_MENU: Partial<View> = { x: 0.62, room: 0.54 };

/** The view for each page: what changes on a wide screen, and on a slim one. */
const PAGES: Record<string, [wide: Partial<View>, slim?: Partial<View>]> = {
  "/": [
    { horizon: 0.5, x: 0.6, y: 0.74, near: 1.15 },
    { horizon: 0.47, y: 0.62, room: 1.1 },
  ],
  "/login": [{ turn: -0.3, horizon: 0.44, x: 0.5, y: 0.8, near: 1.5 }],
  "/world": [
    { horizon: 0.5, x: 0.7, y: 0.76, room: 0.46, glow: 1, left: 0.4 },
    { horizon: 0.57, y: 0.72, room: 0.86, glow: 0.9 },
  ],
  "/status": [
    { turn: 0.08, horizon: 0.4, y: 0.7, glow: 1 },
    { horizon: 0.46, y: 0.62, glow: 0.3 },
  ],
  "/overview": [{ glow: 1 }, { horizon: 0.69, y: 0.83, glow: 1 }],
  "/network": [{ turn: 0.35, horizon: 0.36, y: 0.7, near: 1.3 }],
  "/sensors": [{ turn: 0.18, horizon: 0.3, y: 0.7, near: 1.4 }],
  "/calibration": [{ turn: -0.22, horizon: 0.3, y: 0.76, near: 1.7 }],
  "/drift": [{ turn: 0.3, horizon: 0.3, y: 0.72, near: 1.5 }],
  "/compliance": [{ turn: -0.12, horizon: 0.3, y: 0.7, near: 1.2 }],
  "/classifier": [{ turn: 0.42, horizon: 0.3, y: 0.76, near: 1.6 }],
  "/settings": [{ turn: -0.42, horizon: 0.34, y: 0.78, near: 1.9 }],
  "/agent": [{ turn: 0.1, horizon: 0.42, x: 0.6, y: 0.78, near: 1.6 }],
  "/reports": [{ turn: -0.3, horizon: 0.32, y: 0.74, near: 1.3 }],
};
/**
 * A sensor's page flies to its site. On a small laptop that lies further right, so that the sites
 * beside it stay clear of the text.
 */
const SITE: Partial<View> = { horizon: 0.36, x: 0.66, y: 0.6, near: 2.4, glow: 1 };
const SLIM_SITE: Partial<View> = { horizon: 0.73, y: 0.85, near: 1.6, glow: 1 };

export type Screen = "phone" | "tablet" | "laptop" | "wide";

export function settingOf(path: string, screen: Screen): Setting {
  const [, first = ""] = path.split("/");
  const page = `/${first}`;
  const site = page === "/sensors" && path.length > page.length + 1;
  const open = ["/", "/login", "/status", "/world"].includes(page); // to everyone, without the menu
  const known = page in PAGES;
  const wide = screen === "wide" || screen === "laptop";
  const [forWide, forSlim] = PAGES[page] ?? [{}];
  const view = wide
    ? { ...WIDE, ...forWide, ...(site && SITE), ...(site && screen === "laptop" && { x: 0.76 }) }
    : {
        ...SLIM,
        turn: forWide.turn ?? 0,
        ...forSlim,
        ...(site && SLIM_SITE),
        ...(screen === "tablet" && known && !open && BESIDE_MENU),
      };
  return {
    view,
    live: ["/", "/overview", "/world"].includes(page),
    follow: site || page === "/world",
    main: site || open || page === "/overview",
    dusk: open,
    bare: ["/", "/login"].includes(page) || !known,
  };
}
