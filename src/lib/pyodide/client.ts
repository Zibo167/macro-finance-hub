import { pythonScripts } from "./scripts";
import type { EngineStatus, ModelRequest, ModelResult, WorkerRequest, WorkerResponse } from "./types";

export class PyodideClient {
  private worker?: Worker;
  private requestId = 0;
  private pending?: {
    resolve: (result: ModelResult) => void;
    reject: (error: Error) => void;
  };

  constructor(
    private readonly onStatus: (status: EngineStatus | null) => void,
    private readonly onFailure: (message: string) => void,
  ) {}

  initialize() {
    if (this.worker) return;
    const worker = new Worker("/workers/pyodide-worker.js", { type: "classic" });
    this.worker = worker;
    this.onStatus({ type: "status", stage: "loading-runtime", progress: 2, message: "正在启动本地引擎" });
    const fail = (message: string) => {
      if (this.worker !== worker) return;
      this.reset();
      this.onFailure(message);
    };
    worker.onerror = event => {
      event.preventDefault();
      fail("无法启动计算线程，请检查浏览器设置并重试。");
    };
    worker.onmessageerror = () => fail("计算线程通信失败，请重新运行。");
    worker.onmessage = ({ data }: MessageEvent<WorkerResponse>) => {
      if (this.worker !== worker) return;
      if (data.type === "status") return this.onStatus(data);
      if (data.type === "error" && data.fatal) return fail(data.message);
      if (data.requestId !== this.requestId) return;
      if (data.type === "result") this.pending?.resolve(data.result);
      else this.pending?.reject(new Error(data.message));
      this.pending = undefined;
    };
    worker.postMessage({ type: "init", scripts: pythonScripts } satisfies WorkerRequest);
  }

  async run(request: ModelRequest) {
    if (this.pending) throw new Error("请等待当前任务完成。");
    this.initialize();
    const message: WorkerRequest = { ...request, type: "run", requestId: ++this.requestId };
    return new Promise<ModelResult>((resolve, reject) => {
      this.worker!.postMessage(message);
      this.pending = { resolve, reject };
    });
  }

  reset() {
    this.worker?.terminate();
    this.worker = undefined;
    this.pending?.reject(new DOMException("任务已终止", "AbortError"));
    this.pending = undefined;
    this.onStatus(null);
  }
}
