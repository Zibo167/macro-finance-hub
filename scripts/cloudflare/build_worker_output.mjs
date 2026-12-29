import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const outDir = join(root, "out");
const buildRoot = join(root, ".cloudflare", "output", "v1");
const workerDir = join(buildRoot, "workers", "default");
const bundleDir = join(workerDir, "bundle");
const assetsDir = join(workerDir, "assets");

rmSync(buildRoot, { recursive: true, force: true });
mkdirSync(bundleDir, { recursive: true });
mkdirSync(assetsDir, { recursive: true });

writeFileSync(
  join(buildRoot, "config.json"),
  JSON.stringify({
    producer: { name: "macro-finance-hub", version: "4.1.0" },
    buildContext: { isPreview: false },
  }, null, 2),
);

cpSync(join(root, "scripts", "cloudflare", "worker.mjs"), join(bundleDir, "worker.mjs"));
cpSync(outDir, assetsDir, { recursive: true });

writeFileSync(
  join(workerDir, "worker.config.json"),
  JSON.stringify({
    name: "macro-finance-hub",
    compatibilityDate: "2026-12-29",
    domains: ["macro.zibo-zhou.top"],
    workersDev: true,
    observability: { enabled: true, logs: { enabled: true }, traces: { enabled: true } },
    assets: {
      htmlHandling: "auto-trailing-slash",
      notFoundHandling: "404-page",
      runWorkerFirst: ["/api/private/*"],
    },
    env: {
      ASSETS: { type: "assets" },
    },
    manifest: {
      type: "complete",
      mainModule: "worker.mjs",
      modules: {
        "worker.mjs": { type: "esm" },
      },
    },
  }, null, 2),
);

console.log("Prebuilt Cloudflare Worker + Static Assets bundle written to", buildRoot);
