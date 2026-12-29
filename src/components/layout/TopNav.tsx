"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArrowUpRight, Lock, Menu } from "lucide-react";
import { SearchTrigger } from "@/components/search/GlobalSearchDialog";
import { Drawer } from "@/components/ui/Drawer";
import { BrandMark } from "@/components/ui/BrandMark";

const microURL = process.env.NEXT_PUBLIC_MICRO_FINANCE_URL || "https://micro.zibo-zhou.top";

function SiteSwitcher() {
  return (
    <div className="switcher">
      <a href={microURL} target="_blank" rel="noopener noreferrer">
        微观金融库 <ArrowUpRight size={14} strokeWidth={1.65} />
      </a>
      <span aria-current="true">宏观金融库</span>
    </div>
  );
}

function Navigation() {
  const path = usePathname();
  return (
    <nav className="site-links" aria-label="主导航">
      <Link href="/" aria-current={path === "/" ? "page" : undefined}>研究总览</Link>
      <Link href="/knowledge/" aria-current={path.startsWith("/knowledge") ? "page" : undefined}>知识库</Link>
      <Link href="/sandbox/" aria-current={path.startsWith("/sandbox") ? "page" : undefined}>实战操演</Link>
      <Link href="/data/" aria-current={path.startsWith("/data") ? "page" : undefined}>数据看板</Link>
      <Link href="/workbench/" aria-current={path.startsWith("/workbench") ? "page" : undefined}>计量工作台</Link>
      <Link href="/private/" prefetch={false} className="private-nav-link" aria-current={path.startsWith("/private") ? "page" : undefined}>
        <Lock size={13} strokeWidth={1.75} />私人研究
      </Link>
    </nav>
  );
}

export function TopNav() {
  return (
    <header className="topnav sticky top-0 z-40 h-16 border-b backdrop-blur-md">
      <div className="nav-inner flex h-full items-center">
        <Link href="/" className="brand inline-flex shrink-0 items-center gap-2.5">
          <BrandMark />
          <span><strong>Macro-Finance Hub</strong><small>宏观金融研究库</small></span>
        </Link>
        <Navigation />
        <div className="nav-tools ml-auto flex items-center">
          <SearchTrigger />
          <SiteSwitcher />
          <Drawer title="站点导航" trigger={<Menu size={22} strokeWidth={1.65} />}>
            <Navigation />
            <SiteSwitcher />
          </Drawer>
        </div>
      </div>
    </header>
  );
}
