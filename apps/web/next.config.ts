import type { NextConfig } from "next";

const api = process.env.API_URL ?? "http://localhost:8000";

const config: NextConfig = {
  output: "standalone",
  // The live version (scripts/live.py) keeps its own build beside the one for recorded answers.
  distDir: process.env.BUILD_DIR || ".next",
  reactStrictMode: true,
  poweredByHeader: false,
  // The browser talks to one origin, so the session cookie can stay SameSite=Lax. Where only the
  // web app runs, set RECORDED=1: then app/v1 gives recorded answers of the simulated network.
  rewrites: async () =>
    process.env.RECORDED ? [] : [{ source: "/v1/:path*", destination: `${api}/v1/:path*` }],
  outputFileTracingIncludes: { "/v1/*": ["./demo/recording.json.gz"] },
  // There is a page for every town on Earth. Those made on demand stay in memory, which has a limit,
  // so that nobody can fill the disk with them.
  experimental: { isrFlushToDisk: false },
  headers: async () => [
    {
      source: "/:path*",
      headers: [
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      ],
    },
  ],
};

export default config;
