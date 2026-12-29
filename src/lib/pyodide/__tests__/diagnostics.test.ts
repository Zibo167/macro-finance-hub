import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ModelRunError, PyodideClient } from "../client";
import { pythonScripts } from "../scripts";
import type { ModelIssue, ModelRequest, WorkerRequest, WorkerResponse } from "../types";

const request: ModelRequest = {
  task: "arima", payload: { dates: [], columns: ["x"], values: [], p: 1, d: "auto", q: 1, h: 12 },
};
const issue: ModelIssue = {
  kind: "statistical_block", code: "undetermined_order", suggestedAction: "return_adf",
  headline: "暂时无法自动确定差分阶数，请检查趋势项和滞后设定。",
  guidance: "返回 ADF", diagnosticDetails: { raw: "ValueError: 单整阶数未定" },
};

// Run the classic Worker verbatim. Only substitute the runtime so failure paths require no CDN.
function connect(offline = false) {
  const worker = new Script(readFileSync("public/workers/pyodide-worker.js", "utf8"));
  class Thread {
    onmessage?: (e: { data: WorkerResponse }) => void;
    worker = {
      postMessage: (data: WorkerResponse) => this.onmessage?.({ data }),
      onmessage: (_: { data: WorkerRequest }) => {},
      loadPyodide: () => ({
        loadPackage: async () => {},
        toPy: () => ({ clear() {}, destroy() {} }),
        runPythonAsync: async (code: string) => code === pythonScripts.arima
          ? JSON.stringify({ ...issue, task: "arima" }) : undefined,
      }),
    };
    constructor() {
      worker.runInNewContext({
        self: this.worker,
        importScripts: () => { if (offline) throw new Error("network unavailable"); },
      });
    }
    postMessage(data: WorkerRequest) { this.worker.onmessage({ data }); }
    terminate() {}
  }
  vi.stubGlobal("Worker", Thread);
}

describe("F3 统计拦截与引擎故障", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it("拦截通过 Worker 与客户端完整传递，保留中文首行、详情和引擎", async () => {
    connect();
    const status = vi.fn(), fail = vi.fn();
    const client = new PyodideClient(status, fail);
    const pending = client.run(request);
    await expect(pending).rejects.toBeInstanceOf(ModelRunError);
    await expect(pending).rejects.toMatchObject({ ...issue, message: issue.headline });
    expect(status).toHaveBeenLastCalledWith(expect.objectContaining({ stage: "ready" }));
    expect(fail).not.toHaveBeenCalled();
    client.reset();
  });

  it("两个网络源均不可用时返回可恢复故障，保留底层错误，区别于用户主动取消", async () => {
    connect(true);
    const status = vi.fn();
    const client = new PyodideClient(status, vi.fn());
    await expect(client.run(request)).rejects.toMatchObject({
      kind: "runtime_error", code: "engine_load", suggestedAction: "reset_engine",
      guidance: expect.stringMatching(/网络.*重置/), diagnosticDetails: { raw: "network unavailable" },
    });
    expect(status).toHaveBeenLastCalledWith(null);
  });

  it("浏览器禁止创建工作线程时仍有明确恢复步骤", async () => {
    vi.stubGlobal("Worker", class { constructor() { throw new Error("blocked"); } });
    const client = new PyodideClient(vi.fn(), vi.fn());
    await expect(client.run(request)).rejects.toMatchObject({
      kind: "runtime_error", code: "worker_start", suggestedAction: "reset_engine",
      guidance: expect.stringContaining("权限"), diagnosticDetails: { raw: expect.stringContaining("blocked") },
    });
  });

  it.each([false, true])("超时自动回收线程并可重建，已完成引擎加载 %s", async loaded => {
    vi.useFakeTimers();
    const terminate = vi.fn();
    vi.stubGlobal("Worker", class {
      onmessage?: (e: { data: WorkerResponse }) => void;
      postMessage(message: WorkerRequest) {
        if (loaded && message.type === "init") {
          this.onmessage?.({ data: { type: "status", stage: "ready", progress: 100, message: "就绪" } });
        }
      }
      terminate = terminate;
    });
    const client = new PyodideClient(vi.fn(), vi.fn(), 150);
    const timedOut = client.run(request);
    vi.advanceTimersByTime(151);
    await expect(timedOut).rejects.toMatchObject({
      kind: "runtime_error", code: "timeout", suggestedAction: "reset_engine",
      headline: loaded ? "本地模型计算超时。" : "计算引擎加载超时。",
    });
    expect(terminate).toHaveBeenCalledOnce();
    connect();
    await expect(client.run(request)).rejects.toMatchObject(issue);
    expect(vi.getTimerCount()).toBe(0);
    client.reset();
  });
});
