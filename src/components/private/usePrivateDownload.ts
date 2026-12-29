import { useEffect, useRef, useState } from "react";
import { exportPrivateCsv, PrivateApiError } from "@/lib/private/client";
import type { PrivateExportRequest } from "@/lib/private/types";

// A download belongs to one displayed result, including its range and alignment.
export function usePrivateDownload(
  result: object | null, onActivity: () => void, onAuthFailure: (message: string) => void,
  onError: (message: string) => void,
) {
  const [exporting, setExporting] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => {
    setExporting(false);
    return () => active.current?.abort();
  }, [result]);

  async function download(request: PrivateExportRequest, filename: string) {
    if (!result || exporting) return;
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setExporting(true);
    try {
      const blob = await exportPrivateCsv(request, controller.signal);
      if (controller.signal.aborted) return;
      onActivity();
      const url = URL.createObjectURL(blob);
      const release = () => {
        clearTimeout(timer);
        controller.signal.removeEventListener("abort", release);
        URL.revokeObjectURL(url);
      };
      const timer = setTimeout(release, 1000);
      controller.signal.addEventListener("abort", release, { once: true });
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      link.click();
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof PrivateApiError && (error.status === 401 || error.status === 403)) {
        onAuthFailure(error.message);
      } else {
        onError(error instanceof PrivateApiError ? error.message : "导出失败。");
      }
    } finally {
      if (!controller.signal.aborted) setExporting(false);
    }
  }
  return { exporting, download };
}
