import type { IconName } from "@/components/ui/icons";

export const NAV: { href: string; label: string; icon: IconName; shortcut: string }[] = [
  { href: "/overview", label: "Overview", icon: "overview", shortcut: "o" },
  { href: "/network", label: "Network", icon: "network", shortcut: "n" },
  { href: "/sensors", label: "Sensors", icon: "sensors", shortcut: "s" },
  { href: "/calibration", label: "Calibration", icon: "calibration", shortcut: "c" },
  { href: "/drift", label: "Drift", icon: "drift", shortcut: "d" },
  { href: "/compliance", label: "Compliance", icon: "compliance", shortcut: "m" },
  { href: "/agent", label: "Agent", icon: "agent", shortcut: "a" },
  { href: "/reports", label: "Reports", icon: "report", shortcut: "r" },
  { href: "/classifier", label: "Classifier lab", icon: "lab", shortcut: "l" },
  { href: "/world", label: "World", icon: "world", shortcut: "w" },
  { href: "/settings", label: "Settings", icon: "settings", shortcut: "," },
];
