import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { loadEnv } from "vite";

export default defineConfig({
  esbuild: { jsx: "automatic" },
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    environment: "node", include: ["src/**/*.test.ts"],
    env: loadEnv("test", process.cwd(), ["PYTHONPATH", "OPENBLAS_NUM_THREADS"]),
  },
});
