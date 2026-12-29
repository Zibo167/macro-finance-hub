export function handlePrivateRequest(
  request: Request,
  env: Record<string, unknown>,
  options?: {
    allowedHost?: string;
    allowHttp?: boolean;
    nowMs?: () => number;
    idleTimeout?: number;
    absoluteTimeout?: number;
    windowSec?: number;
    maxFailures?: number;
  },
): Promise<Response>;

declare const worker: {
  fetch(request: Request, env: Record<string, unknown>): Promise<Response>;
};
export default worker;
