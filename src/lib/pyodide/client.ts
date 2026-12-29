import { pythonScripts } from "./scripts";
import type { EngineStatus, ModelIssue, ModelRequest, ModelResult, WorkerRequest, WorkerResponse } from "./types";

export class ModelRunError extends Error {
  readonly name = "ModelRunError";
  constructor(readonly issue: ModelIssue) {
    super(issue.headline);
  }
  get kind() { return this.issue.kind; }
  get code() { return this.issue.code; }
  get headline() { return this.issue.headline; }
  get guidance() { return this.issue.guidance; }
  get diagnosticDetails() { return this.issue.diagnosticDetails; }
  get suggestedAction() { return this.issue.suggestedAction; }
}

function threadIssue(code: "worker_start" | "worker_message", error: unknown): ModelIssue {
  const startup = code === "worker_start";
  return {
    kind: "runtime_error", code, suggestedAction: "reset_engine",
    headline: startup ? "无法启动计算线程。" : "计算线程通信失败。",
    guidance: startup ? "请检查浏览器的工作线程权限，重置引擎后重试。" : "请重置引擎并重新运行，仍失败时刷新页面。",
    diagnosticDetails: { raw: String(error) },
  };
}

export class PyodideClient {
  private worker?: Worker;
  private requestId = 0;
  private deadline?: ReturnType<typeof setTimeout>;
  private ready = false;
  private pending?: {
    resolve: (result: ModelResult) => void;
    reject: (error: Error) => void;
  };

  constructor(
    private readonly onStatus: (status: EngineStatus | null) => void,
    private readonly onFailure: (message: string, issue: ModelIssue) => void,
    private readonly timeoutMs = 180_000,
  ) {}

  private fail(issue: ModelIssue) {
    const pending = this.pending;
    this.pending = undefined;
    this.reset();
    if (pending) pending.reject(new ModelRunError(issue));
    else this.onFailure(issue.headline + issue.guidance, issue);
  }

  // A network stall during initialization or a hung WASM task cannot signal its own failure.
  private armDeadline() {
    clearTimeout(this.deadline);
    this.deadline = setTimeout(() => this.fail({
      kind: "runtime_error", code: "timeout", suggestedAction: "reset_engine",
      headline: this.ready ? "本地模型计算超时。" : "计算引擎加载超时。",
      guidance: this.ready ? "请重置引擎，减少变量或缩短样本区间后重试。" : "请检查网络连接，重置引擎后重试。",
      diagnosticDetails: { raw: (this.ready ? "run" : "init") + " timeout " + this.timeoutMs + " ms" },
    }), this.timeoutMs);
  }

  initialize() {
    if (this.worker) return;
    let worker: Worker;
    try {
      worker = new Worker("/workers/pyodide-worker.js", { type: "classic" });
    } catch (error) {
      throw new ModelRunError(threadIssue("worker_start", error));
    }
    this.worker = worker;
    this.armDeadline();
    this.onStatus({ type: "status", stage: "loading-runtime", progress: 2, message: "正在启动本地引擎" });
    worker.onerror = event => {
      event.preventDefault();
      if (this.worker === worker) this.fail(threadIssue("worker_start", event.message));
    };
    worker.onmessageerror = event => {
      if (this.worker === worker) this.fail(threadIssue("worker_message", event.type));
    };
    worker.onmessage = ({ data }: MessageEvent<WorkerResponse>) => {
      if (this.worker !== worker) return;
      if (data.type === "status") {
        if (data.stage === "ready" && !this.ready) {
          this.ready = true;
          if (this.pending) this.armDeadline();
          else clearTimeout(this.deadline);
        }
        return this.onStatus(data);
      }
      if (data.type === "error" && data.fatal) return this.fail(data);
      if (data.requestId !== this.requestId) return;
      clearTimeout(this.deadline);
      if (data.type === "result") this.pending?.resolve(data.result);
      else this.pending?.reject(new ModelRunError(data));
      this.pending = undefined;
    };
    try {
      worker.postMessage({ type: "init", scripts: pythonScripts } satisfies WorkerRequest);
    } catch (error) {
      this.reset();
      throw new ModelRunError(threadIssue("worker_message", error));
    }
  }

  async run(request: ModelRequest) {
    if (this.pending) throw new Error("请等待当前任务完成。");
    this.initialize();
    const message: WorkerRequest = { ...request, type: "run", requestId: ++this.requestId };
    return new Promise<ModelResult>((resolve, reject) => {
      this.pending = { resolve, reject };
      if (this.ready) this.armDeadline();
      try {
        this.worker!.postMessage(message);
      } catch (error) {
        this.pending = undefined;
        this.reset();
        reject(new ModelRunError(threadIssue("worker_message", error)));
      }
    });
  }

  reset() {
    clearTimeout(this.deadline);
    this.ready = false;
    this.worker?.terminate();
    this.worker = undefined;
    this.pending?.reject(new DOMException("任务已终止", "AbortError"));
    this.pending = undefined;
    this.onStatus(null);
  }
}
