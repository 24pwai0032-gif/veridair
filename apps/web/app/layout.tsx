import type { Metadata, Viewport } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import type { ReactNode } from "react";
import { Toaster } from "@/components/ui/toast";
import "./globals.css";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });
const mono = JetBrains_Mono({ subsets: ["latin"], variable: "--font-jetbrains", display: "swap" });

export const metadata: Metadata = {
  title: { default: "Veridair", template: "%s · Veridair" },
  description:
    "Veridair calibrates low-cost air sensors of any brand, spots the ones that drift, and reports air quality with an honest confidence range.",
};
export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: "#0b0f14" },
    { media: "(prefers-color-scheme: light)", color: "#f5f7f8" },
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
      className={`${inter.variable} ${mono.variable} font-sans`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME }} />
      </head>
      <body>
        {children}
        <Toaster />
      </body>
    </html>
  );
}
