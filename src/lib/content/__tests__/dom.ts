import { act, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, vi } from "vitest";

const cleanups: (() => void)[] = [];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

afterEach(async () => {
  await act(async () => cleanups.splice(0).forEach(dispose => dispose()));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
  window.sessionStorage.clear();
});

export async function mount(element: ReactElement) {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  cleanups.push(() => {
    root.unmount();
    container.remove();
  });
  await act(async () => root.render(element));
  return container;
}

export function button(container: HTMLElement, text: string) {
  const match = Array.from(container.querySelectorAll("button")).find(el => el.textContent.includes(text));
  if (!match) throw new Error(`找不到按钮「${text}」`);
  return match;
}

export async function click(element: HTMLElement) {
  await act(async () => element.click());
}

export async function download(container: HTMLElement, label: string, filename?: string) {
  const save = vi.fn((_file: Blob) => "blob:csv");
  const url = URL;
  vi.stubGlobal("URL", class extends url {
    static createObjectURL = save;
    static revokeObjectURL = vi.fn();
  });
  const anchor = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  try {
    await click(button(container, label));
    expect(anchor).toHaveBeenCalledOnce();
    if (filename) expect(anchor.mock.instances[0]).toMatchObject({ download: filename });
    vi.advanceTimersByTime(1000);
    return (await save.mock.calls[0][0].text()).replace(/^\uFEFF/, "");
  } finally {
    vi.useRealTimers();
    anchor.mockRestore();
    vi.stubGlobal("URL", url);
  }
}

export async function change(element: HTMLSelectElement, value: string) {
  await act(async () => {
    element.value = value;
    if (element.value !== value) throw new Error(`找不到选项「${value}」`);
    element.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
