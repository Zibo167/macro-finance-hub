"use client";

import {
  createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode,
} from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { CornerDownLeft, Search, X } from "lucide-react";
import { searchArticles, tokenize } from "@/lib/content/search";
import { disciplines, type SearchEntry } from "@/types/content";

const OpenSearch = createContext<() => void>(() => {});

export function SearchTrigger({ large = false }: { large?: boolean }) {
  const open = useContext(OpenSearch);
  const [mac, setMac] = useState(false);
  useEffect(() => setMac(/Mac|iPhone|iPad/.test(navigator.platform)), []);
  return (
    <button type="button" className={large ? "search-trigger large" : "search-trigger"}
      aria-haspopup="dialog" aria-label="全局搜索" aria-keyshortcuts="Control+k Meta+k" onClick={open}>
      <Search size={large ? 18 : 16} strokeWidth={1.65} />
      <span>{large ? "搜索文章、公式或关键词" : "搜索"}</span>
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

export function GlobalSearchDialog({ index, children }: { index: SearchEntry[]; children: ReactNode }) {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const terms = tokenize(query);
  const results = searchArticles(index, query);

  const open = useCallback(() => {
    document.querySelector<HTMLDialogElement>(".drawer dialog[open]")?.close();
    setQuery("");
    setActive(0);
    dialog.current?.showModal();
    input.current?.focus();
  }, []);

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
              aria-activedescendant={results.length ? `result-${active}` : undefined}
              className="min-w-0 flex-1 py-2" value={query}
              placeholder="搜索标题、章节、公式或正文…"
              onChange={event => { setActive(0); setQuery(event.target.value); }}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing || !results.length) return;
                if (event.key === "Enter") {
                  event.preventDefault();
                  dialog.current?.close();
                  router.push(results[active].href);
                } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  event.preventDefault();
                  const next = (active + (event.key === "ArrowDown" ? 1 : -1) + results.length) % results.length;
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
              {terms.length ? `找到 ${results.length} 篇研究` : "推荐阅读"}
            </p>
            <div id="search-results" role="listbox" aria-label="搜索结果">
              {results.map(({ article, snippet, href }, i) => (
                <Link key={article.slug} id={`result-${i}`} href={href} role="option"
                  tabIndex={-1} aria-selected={active === i} onMouseMove={() => setActive(i)}
                  onClick={() => dialog.current?.close()}>
                  <span className="meta">
                    <Highlight text={disciplines[article.discipline].name} terms={terms} /> · 专题 0{article.chapter}
                  </span>
                  <strong><Highlight text={article.title} terms={terms} /></strong>
                  <p><Highlight text={snippet || article.summary} terms={terms} /></p>
                </Link>
              ))}
            </div>
            {!results.length && <p className="px-4 py-8 text-center">试试更短的关键词，如「利率」或「CIP」。</p>}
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
