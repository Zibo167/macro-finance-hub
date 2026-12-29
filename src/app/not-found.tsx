import Link from "next/link";
import { ArrowRight } from "lucide-react";

export default function NotFound() {
  return (
    <div className="wrap py-28">
      <p className="eyebrow">404</p>
      <h1 className="editorial my-6 text-4xl">未找到这篇研究</h1>
      <p className="mb-8">请检查网址，或在知识库中按学科或关键词查找文章。</p>
      <Link href="/knowledge/" className="button-primary">浏览知识库 <ArrowRight size={16} strokeWidth={1.65} /></Link>
    </div>
  );
}
