import { defineConfig } from "tsdown";

export default defineConfig({
  entry: "src/index.ts",
  dts: {
    generator: "tsgo",
    typecheck: true,
  },
  sourcemap: true,
  unbundle: true,
  clean: true,
});
