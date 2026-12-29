import { ArrowUpRight } from "lucide-react";

export function Footer() {
  return (
    <footer className="footer border-t">
      <div className="wrap flex flex-wrap items-center justify-between gap-4">
        <p><strong>Macro-Finance Hub</strong><span>货币银行学与国际金融学研究库</span></p>
        <a href="https://zibo-zhou.top" className="inline-flex items-center gap-1">
          返回个人主站 <ArrowUpRight size={15} strokeWidth={1.65} />
        </a>
      </div>
    </footer>
  );
}
