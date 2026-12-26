import type { Metadata, Viewport } from "next";
import { Hanken_Grotesk } from "next/font/google";
import type { ReactNode } from "react";
import { Toaster } from "@/components/ui/toast";
import { Backdrop } from "@/components/world/backdrop";
import "./globals.css";

const hanken = Hanken_Grotesk({ subsets: ["latin"], variable: "--font-hanken", display: "swap" });

export const metadata: Metadata = {
  title: { default: "Veridair", template: "%s · Veridair" },
  description:
    "Veridair calibrates low-cost air sensors of any brand, spots the ones that drift, and reports air quality with an honest confidence range.",
};
export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: "#141e22" },
    { media: "(prefers-color-scheme: light)", color: "#d9e4e8" },
  ],
};

// Runs before the first paint, so the saved theme never flashes. The app is dark by default.
const THEME = `try{document.documentElement.dataset.theme=localStorage.getItem("veridair.theme")||"dark"}catch{}`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html
      lang="en"
      data-theme="dark"
      suppressHydrationWarning
      className={`${hanken.variable} font-sans`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME }} />
      </head>
      <body>
        <Backdrop />
        {children}
        <Toaster />
      </body>
    </html>
  );
}
