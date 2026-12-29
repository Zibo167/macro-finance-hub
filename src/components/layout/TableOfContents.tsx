"use client";

import { useEffect, useState } from "react";
import { List } from "lucide-react";
import type { TocItem } from "@/types/content";

export function TableOfContents({ items }: { items: TocItem[] }) {
  const [active, setActive] = useState<string | undefined>(items[0]?.id);

  useEffect(() => {
    const headings = items.map(({ id }) => document.getElementById(id)).filter(h => h !== null);
    function update() {
      const atEnd = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2;
      const top = Math.max(120, window.innerHeight * 0.22);
      const current = headings.filter(h => h.getBoundingClientRect().top <= top).at(-1);
      setActive((atEnd ? headings.at(-1) : current ?? headings[0])?.id);
    }

    const observer = new IntersectionObserver(update, { rootMargin: "-64px 0px -55% 0px" });
    headings.forEach(h => observer.observe(h));
    // Include jumps past an entire heading and the short final section.
    let frame = 0;
    function schedule() {
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; update(); });
    }
    update();
    window.addEventListener("scroll", schedule, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule);
      observer.disconnect();
    };
  }, [items]);

  return (
    <nav className="toc" aria-label="本文目录">
      <h2 className="flex items-center gap-2"><List size={17} strokeWidth={1.65} /> 本文目录</h2>
      {items.map(({ id, title, depth }) => (
        <a key={id} href={`#${id}`} data-depth={depth} aria-current={active === id ? "location" : undefined}>
          {title}
        </a>
      ))}
    </nav>
  );
}
