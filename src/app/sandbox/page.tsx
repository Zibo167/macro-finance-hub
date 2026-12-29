import { Sandbox } from "@/components/sandbox/Sandbox";

export const metadata = {
  title: "实战操演",
  description: "推演央行政策与收益率曲线，核算抛补套利边界，比较开放经济均衡，并练习八个宏观情景。",
};

export default function SandboxPage() {
  return <div className="wrap sandbox tabular-nums"><Sandbox /></div>;
}
