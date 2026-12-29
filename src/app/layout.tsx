import type { Metadata } from "next";
import type { ReactNode } from "react";
import "katex/dist/katex.min.css";
import "./globals.css";
import { TopNav } from "@/components/layout/TopNav";
import { siteIcon } from "@/components/ui/BrandMark";
import { Footer } from "@/components/layout/Footer";
import { GlobalSearchDialog } from "@/components/search/GlobalSearchDialog";
import { getSearchCatalog } from "@/lib/content";

export const metadata: Metadata = {
  icons: { icon: siteIcon },
  title: {
    default: "宏观金融研究库 · Macro-Finance Hub",
    template: "%s | 宏观金融研究库",
  },
  description: "从货币创造、利率期限结构到汇率平价与开放经济政策，借助公式推导和可复核的算例研读宏观金融。",
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  const catalog = await getSearchCatalog();
  return (
    <html lang="zh-CN">
      <body className="flex min-h-dvh flex-col">
        <a className="skip-link" href="#main">跳至正文</a>
        <GlobalSearchDialog catalog={catalog}>
          <TopNav />
          <main className="flex-1" id="main">{children}</main>
          <Footer />
        </GlobalSearchDialog>
      </body>
    </html>
  );
}
