"use client";

import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode,
} from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ArrowRight, CornerDownLeft, Search, TriangleAlert, X } from "lucide-react";
import { normalizeSearchQuery, tokenize } from "@/lib/content/search";
import { searchCatalog } from "@/lib/search/catalog";
import type { CatalogEntry } from "@/types/content";

const OpenSearch = createContext<() => void>(() => {});

function normalizePath(pathname: string) {
  return pathname.endsWith("/") ? pathname : pathname + "/";
}

function dispatchRouteSync(href: string) {
  if (typeof window === "undefined") return;
  try {
    const target = new URL(href, window.location.origin);
    if (normalizePath(target.pathname) === normalizePath(window.location.pathname)) {
      window.dispatchEvent(new CustomEvent("macro:navigate", { detail: { href, search: target.search } }));
    }
  } catch {
    // Ignore malformed relative links.
  }
}

export function SearchTrigger({ large = false }: { large?: boolean }) {
  const open = useContext(OpenSearch);
  const [mac, setMac] = useState(false);
  useEffect(() => setMac(/Mac|iPhone|iPad/.test(navigator.platform)), []);
  return (
    <button type="button" className={large ? "search-trigger large" : "search-trigger"}
      aria-haspopup="dialog" aria-label="全局搜索" aria-keyshortcuts="Control+k Meta+k" onClick={open}>
      <Search size={large ? 18 : 16} strokeWidth={1.65} />
      <span>{large ? "搜索文章、模型、数据或利差" : "搜索"}</span>
      <kbd>{mac ? "⌘ K" : "Ctrl K"}</kbd>
    </button>
  );
}

function Highlight({ text, terms }: { text: string; terms: string[] }) {
  if (!terms.length) return text;
  const escaped = terms.map(term => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return text.split(new RegExp(`(${escaped.join("|")})`, "ig")).map((part, i) =>
    i % 2 ? <mark key={i}>{part}</mark> : part
  );
}

export function GlobalSearchDialog({ catalog, children }: { catalog: CatalogEntry[]; children: ReactNode }) {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const normalized = normalizeSearchQuery(query);
  const terms = useMemo(() => tokenize(normalized), [normalized]);
  const { groups, directionNotice } = useMemo(() => searchCatalog(catalog, query), [catalog, query]);
  const flatEntries = useMemo(() => groups.flatMap(group => group.entries), [groups]);
  const indexById = useMemo(() => new Map(flatEntries.map((item, i) => [item.id, i])), [flatEntries]);
  const safeActive = flatEntries.length ? Math.min(active, flatEntries.length - 1) : 0;

  const open = useCallback(() => {
    document.querySelector<HTMLDialogElement>(".drawer dialog[open]")?.close();
    setQuery("");
    setActive(0);
    dialog.current?.showModal();
    input.current?.focus();
  }, []);

  const navigate = useCallback((href: string) => {
    dialog.current?.close();
    router.push(href);
    dispatchRouteSync(href);
  }, [router]);

  function handleLinkClick(event: MouseEvent<HTMLAnchorElement>, href: string) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
      dialog.current?.close();
      return;
    }
    dialog.current?.close();
    dispatchRouteSync(href);
  }

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (event.isComposing) return;
      if (event.key === "Escape" && dialog.current?.open) {
        event.preventDefault();
        dialog.current.close();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        if (dialog.current?.open) dialog.current.close();
        else open();
      }
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [open]);

  return (
    <OpenSearch.Provider value={open}>
      {children}
      <dialog className="search-dialog" aria-label="搜索研究库" ref={dialog}
        onClick={event => { if (event.target === dialog.current) dialog.current.close(); }}>
        <div>
          <div className="flex items-center gap-3 border-b px-5 py-3">
            <Search size={21} strokeWidth={1.65} />
            <input ref={input} type="text" role="combobox" aria-controls="search-results"
              aria-expanded="true" aria-autocomplete="list" aria-label="关键词" autoComplete="off"
              aria-activedescendant={flatEntries.length ? `result-${safeActive}` : undefined}
              className="min-w-0 flex-1 py-2" value={query}
              placeholder="搜索文章、计量模型、数据集、10Y−2Y 或剪刀差…"
              onChange={event => { setActive(0); setQuery(event.target.value); }}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing || !flatEntries.length) return;
                if (event.key === "Enter") {
                  event.preventDefault();
                  navigate(flatEntries[safeActive].href);
                } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  event.preventDefault();
                  const next = (safeActive + (event.key === "ArrowDown" ? 1 : -1) + flatEntries.length) % flatEntries.length;
                  setActive(next);
                  document.getElementById(`result-${next}`)?.scrollIntoView({ block: "nearest" });
                }
              }} />
            <button type="button" aria-label="关闭搜索" className="icon-button" onClick={() => dialog.current?.close()}>
              <X size={19} strokeWidth={1.65} />
            </button>
          </div>
          <div className="search-list">
            <p className="meta px-3 py-2" aria-live="polite">
              {directionNotice
                ? "减法方向相反 · 请确认口径后再对照查看"
                : terms.length
                  ? `找到 ${flatEntries.length} 条相关入口（${groups.length} 个分组）`
                  : `全站索引 ${flatEntries.length} 条 · 可直接搜 ADF、ARIMA、10Y−2Y、剪刀差`}
            </p>
            {directionNotice && (
              <div className="search-direction-notice" role="status">
                <div className="search-direction-head">
                  <TriangleAlert size={16} strokeWidth={1.65} />
                  <strong>减法方向相反提示</strong>
                </div>
                <p>{directionNotice.message}</p>
                <Link href={directionNotice.href} className="search-direction-link"
                  onClick={event => handleLinkClick(event, directionNotice.href)}>
                  {directionNotice.label} <ArrowRight size={15} strokeWidth={1.65} />
                </Link>
              </div>
            )}
            <div id="search-results" role="listbox" aria-label="搜索结果">
              {groups.map(group => (
                <section key={group.type} className="search-group" aria-label={group.group}>
                  <h3 className="search-group-title">
                    <span>{group.group}</span>
                    <small>{group.entries.length}</small>
                  </h3>
                  {group.entries.map(item => {
                    const idx = indexById.get(item.id) ?? 0;
                    return (
                      <Link key={item.id} id={`result-${idx}`} href={item.href} role="option"
                        tabIndex={-1} aria-selected={safeActive === idx}
                        onMouseMove={() => setActive(idx)}
                        onClick={event => handleLinkClick(event, item.href)}>
                        <div className="search-item-meta">
                          <span className="search-source-badge" data-source={item.sourceKind}>{item.sourceKind}</span>
                          <span className="meta">{item.group}</span>
                        </div>
                        <strong><Highlight text={item.title} terms={terms} /></strong>
                        <p><Highlight text={item.summary} terms={terms} /></p>
                      </Link>
                    );
                  })}
                </section>
              ))}
            </div>
            {!directionNotice && !flatEntries.length && (
              <p className="px-4 py-8 text-center">试试更短的关键词，如「ADF」「10Y−2Y」「剪刀差」或「CIP」。</p>
            )}
          </div>
          <div className="search-hints flex gap-5 border-t px-5 py-3">
            <span>↑ ↓ 选择</span><span><CornerDownLeft size={13} strokeWidth={1.65} /> 打开</span>
            <span className="ml-auto">Esc 关闭</span>
          </div>
        </div>
      </dialog>
    </OpenSearch.Provider>
  );
}
