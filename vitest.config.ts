import { defineConfig } from "vitest/config";
import { playwright } from "@vitest/browser-playwright";

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "browser",
          include: ["src/**/*.{test,spec}.{ts,js}"],
          exclude: ["src/**/*.node.{test,spec}.{ts,js}"],
          browser: {
            enabled: true,
            headless: true,
            provider: playwright(),
            instances: [{ browser: "chromium" }],
          },
        },
      },
      {
        test: {
          name: "node",
          environment: "node",
          include: ["src/**/*.{test,spec}.{ts,js}"],
          exclude: ["src/**/*.browser.{test,spec}.{ts,js}"],
        },
      },
    ],
    coverage: {
      reportsDirectory: ".vitest/coverage",
    },
  },
});
