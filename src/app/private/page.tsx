import type { Metadata } from "next";
import { PrivateWorkspace } from "@/components/private/PrivateWorkspace";

export const metadata: Metadata = {
  title: "私人研究工作台",
  description: "仅限本人服务端鉴权后访问的私人宏观研究工作台，支持月度概览、专题研究、多指标对比与本地计量实证。",
};

export default function PrivatePage() {
  return <PrivateWorkspace />;
}
