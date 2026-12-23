import next from "eslint-config-next/core-web-vitals";
import typescript from "eslint-config-next/typescript";

const config = [
  ...next,
  ...typescript,
  {
    ignores: [
      ".next/**",
      ".next-live/**",
      "lib/api/schema.d.ts",
      "playwright-report/**",
      "test-results/**",
    ],
  },
];

export default config;
