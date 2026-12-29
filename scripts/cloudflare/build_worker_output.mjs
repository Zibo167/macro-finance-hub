import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const outDir = join(root, "out");
const buildRoot = join(root, ".cloudflare", "output", "v1");
const workerDir = join(buildRoot, "workers", "default");
const bundleDir = join(workerDir, "bundle");
const assetsDir = join(workerDir, "assets");

const workerModules = [
  "worker.mjs",
  "private-auth.mjs",
  "private-repo.mjs",
  "private-topics.mjs",
];

function resolvePrivateD1Config() {
  const idFromEnv = process.env.MACRO_PRIVATE_D1_ID?.trim();
  const nameFromEnv = process.env.MACRO_PRIVATE_D1_NAME?.trim() || "macro-private-db";
  if (idFromEnv) {
    return { id: idFromEnv, name: nameFromEnv };
  }
  const metaPath = process.env.MACRO_PRIVATE_D1_META || join(homedir(), "MacroPrivate", "config", "d1-meta.json");
  if (existsSync(metaPath)) {
    const parsed = JSON.parse(readFileSync(metaPath, "utf8").replace(/^\uFEFF/, ""));
    if (parsed?.uuid) {
      return { id: String(parsed.uuid), name: String(parsed.name || "macro-private-db") };
    }
  }
  return null;
}

rmSync(buildRoot, { recursive: true, force: true });
mkdirSync(bundleDir, { recursive: true });
mkdirSync(assetsDir, { recursive: true });

writeFileSync(
  join(buildRoot, "config.json"),
  JSON.stringify(
    {
      producer: { name: "macro-finance-hub", version: "4.2.0" },
      buildContext: { isPreview: false },
    },
    null,
    2,
  ),
);

const modulesManifest = {};
for (const file of workerModules) {
  cpSync(join(root, "scripts", "cloudflare", file), join(bundleDir, file));
  modulesManifest[file] = { type: "esm" };
}
cpSync(outDir, assetsDir, { recursive: true });

const envConfig = {
  ASSETS: { type: "assets" },
};
const d1 = resolvePrivateD1Config();
if (d1) {
  envConfig.PRIVATE_DB = {
    type: "d1",
    name: d1.name,
    id: d1.id,
  };
}

writeFileSync(
  join(workerDir, "worker.config.json"),
  JSON.stringify(
    {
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
      env: envConfig,
      manifest: {
        type: "complete",
        mainModule: "worker.mjs",
        modules: modulesManifest,
      },
    },
    null,
    2,
  ),
);

console.log(
  "Prebuilt Cloudflare Worker + Static Assets bundle written to",
  buildRoot,
  d1 ? `(with D1 binding PRIVATE_DB -> ${d1.name})` : "(static + fallback mode, no D1 bound)",
);
