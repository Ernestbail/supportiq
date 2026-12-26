import path from "node:path";

import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(process.cwd(), "src"),
      "server-only": path.resolve(
        process.cwd(),
        "src/test/server-only.ts"
      ),
    },
  },

  test: {
    environment: "node",
    exclude: [
      ...configDefaults.exclude,
      "**/__integration__/**",
    ],
  },
});
