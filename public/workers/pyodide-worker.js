"use strict";

const primary = "https://cdn.jsdelivr.net/pyodide/v0.27.5/full/";
const backup = "https://unpkg.com/pyodide@0.27.5/";
const packages = ["numpy", "pandas", "scipy", "statsmodels"];
let runtime;
let scripts;
let queue = Promise.resolve();

function status(stage, message, progress) {
  self.postMessage({ type: "status", stage, message, progress });
}

function ready() {
  status("ready", "已就绪 · 本地浏览器 Python 运行中", 100);
}

async function initialize() {
  status("loading-runtime", "正在加载 Pyodide WASM", 8);
  let indexURL = primary;
  try {
    importScripts(primary + "pyodide.js");
  } catch {
    status("loading-runtime", "正在从备用源加载 Pyodide WASM", 12);
    indexURL = backup;
    importScripts(backup + "pyodide.js");
  }
  const py = await self.loadPyodide({ indexURL });
  status("loading-packages", "正在加载 NumPy、pandas、SciPy 与 statsmodels", 40);
  // The npm distribution on unpkg omits wheels and the OpenBLAS archive.
  // Keep the locked filenames and integrity checks when resolving those assets.
  const originalFetch = self.fetch;
  if (indexURL === backup) {
    self.fetch = (input, options) => {
      const url = String(input);
      return originalFetch(url.startsWith(backup) && /\.(whl|zip)$/.test(url)
        ? primary + url.slice(backup.length) : input, options);
    };
  }
  try {
    await py.loadPackage(packages);
  } finally {
    self.fetch = originalFetch;
  }
  status("loading-packages", "正在初始化科学计算库", 88);
  await py.runPythonAsync("import numpy, pandas, scipy, statsmodels.api");
  return py;
}

async function handle({ type, requestId, task, payload, scripts: sources }) {
  try {
    if (type === "init") {
      scripts = sources;
      runtime ??= await initialize();
      ready();
      return;
    }
    if (type !== "run" || !runtime || !Object.hasOwn(scripts, task)) {
      throw new Error("请先初始化引擎并选择有效的计量模型。");
    }
    status("running", "正在本地估计模型", 100);
    const globals = runtime.toPy({ payload_json: JSON.stringify(payload) });
    try {
      const json = await runtime.runPythonAsync(scripts[task], { globals });
      const result = JSON.parse(json);
      if (result.task !== task) throw new Error("模型返回的结果类型不符。");
      if (result.kind === "statistical_block") {
        self.postMessage({ type: "error", requestId, fatal: false, ...result });
      } else {
        self.postMessage({ type: "result", requestId, result });
      }
    } finally {
      globals.clear();
      globals.destroy();
    }
    ready();
  } catch (error) {
    self.postMessage({
      type: "error", requestId, fatal: !runtime, kind: "runtime_error",
      code: runtime ? "execution" : "engine_load", suggestedAction: "reset_engine",
      headline: runtime ? "本地计算发生异常。" : "计算引擎加载失败。",
      guidance: runtime ? "请重置引擎后重新运行，若仍失败请保留诊断详情。" : "请检查网络连接与浏览器加载权限，重置引擎后重试。",
      diagnosticDetails: { raw: String(error?.message || error) },
    });
    if (runtime) ready();
  }
}

self.onmessage = ({ data }) => {
  queue = queue.then(() => handle(data));
};
