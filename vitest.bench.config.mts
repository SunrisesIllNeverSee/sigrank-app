import { defineConfig } from "vitest/config";
import codspeedPlugin from "@codspeed/vitest-plugin";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));

// Benchmarks for the server hot paths (ingest + board assembly). Run with
// `npm run bench`; CI runs the same command under CodSpeed (.github/workflows/codspeed.yml).
export default defineConfig({
  plugins: [codspeedPlugin()],
  test: {
    environment: "node",
    benchmark: {
      include: ["benches/**/*.bench.ts"],
      // Calls between lib/ modules go through the module runner's export
      // getters. The bench files call through local references; the getter cost
      // left inside lib/ is a constant per call and does not hide regressions.
      suppressExportGetterWarnings: true,
    },
  },
  resolve: {
    alias: {
      "@": root,
      "server-only": resolve(root, "node_modules/server-only/empty.js"),
    },
  },
});
