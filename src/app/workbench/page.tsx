import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Workbench } from "@/components/workbench/Workbench";
import { loadMacroDataset, macroDatasets } from "@/lib/quant/datasets";

export const metadata = {
  title: "计量工作台",
  description: "在本地浏览器使用 Python 进行 ADF 检验、ARIMA 预测、GARCH 波动率建模、协整检验与 VAR 脉冲响应分析。",
};

export default async function WorkbenchPage() {
  const datasets = await Promise.all(macroDatasets.map(meta =>
    loadMacroDataset(meta, path => readFile(join(process.cwd(), "public", path), "utf8"))));
  return <Workbench datasets={datasets} />;
}
