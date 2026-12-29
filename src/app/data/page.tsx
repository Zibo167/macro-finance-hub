import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { DataDashboard } from "@/components/data/DataDashboard";
import { loadMacroDataset, macroDatasets } from "@/lib/quant/datasets";

export const metadata = {
  title: "宏观数据看板",
  description: "对比中美利率、汇率与全球流动性，查看利差倒挂区间、相关性和描述统计，或在本地分析自己的 CSV。",
};

export default async function DataPage() {
  const datasets = await Promise.all(macroDatasets.map(meta =>
    loadMacroDataset(meta, path => readFile(join(process.cwd(), "public", path), "utf8"))));
  return <DataDashboard datasets={datasets} />;
}
