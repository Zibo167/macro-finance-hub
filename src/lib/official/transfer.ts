import { z } from "zod";
import {
  parseMacroCsv, prepareWorkbenchDataset, serializeDatasetToCsv, type MacroDataset, type TransferOptions,
} from "../quant/csv";
import { annotateDataset, describeUpload, macroDatasets, spreadDefinition, type DatasetMeta } from "../quant/datasets";
import { officialMeta, rebuildOfficialSelection } from "./datasets";
import { loadOfficial, type OfficialReader } from "./snapshot";

const envelope = z.object({ id: z.string(), name: z.string(), csv: z.string() });

export function createDashboardTransfer(meta: DatasetMeta, source: MacroDataset, options: TransferOptions) {
  const data = prepareWorkbenchDataset(source, options);
  if (data.metadata?.modelBlock) throw new Error(data.metadata.modelBlock);
  if (!data.rows.length) throw new Error("所选区间内没有观测。");
  return JSON.stringify({ id: meta.id, name: meta.name, csv: serializeDatasetToCsv(data) });
}

// sessionStorage is editable. Recover built-in provenance only by replaying the exact selection locally.
export async function restoreDashboardTransfer(
  raw: string, datasets: readonly MacroDataset[], read?: OfficialReader,
): Promise<{ data: MacroDataset; meta: DatasetMeta }> {
  const { name, id, csv } = envelope.parse(JSON.parse(raw));
  const parsed = parseMacroCsv(csv);
  const info = parsed.metadata;
  const builtin = macroDatasets.find(m => m.id === id);
  if (builtin && info?.spread) {
    const original = datasets.find(d => d.metadata?.sourceKind === "simulation" && d.metadata.parameters.dataset === id);
    const { left, right, multiplier, columnId } = info.spread;
    const a = builtin.columns.find(c => c.key === left), b = builtin.columns.find(c => c.key === right);
    if (original && a && b && a !== b) {
      const spread = spreadDefinition(a, b, multiplier === 100, info.spread.customDefinition);
      const data = prepareWorkbenchDataset(original, {
        start: parsed.rows[0].date, end: parsed.rows.at(-1)?.date, includeSpread: Boolean(columnId), spread,
      });
      if (serializeDatasetToCsv(data) === csv) {
        const columns = [...builtin.columns];
        if (columnId) columns.push({ key: columnId, label: a.label + " − " + b.label,
          axis: "right", unit: spread.unit, digits: 2 });
        return { data, meta: { ...builtin, columns, defaultSpread: [left, right] } };
      }
    }
  }
  if (id === "us_treasury_history" || id === "cn_monetary_vintages") {
    const state = await loadOfficial(read, info?.snapshotId);
    const data = state.snapshot && rebuildOfficialSelection(state.snapshot, parsed);
    if (!data || officialMeta(data).id !== id || serializeDatasetToCsv(data) !== csv) {
      throw new Error("无法核对看板引用的历史快照，请重新选择版本。");
    }
    if (data.metadata?.modelBlock) throw new Error(data.metadata.modelBlock);
    return { data, meta: officialMeta(data) };
  }
  const meta = describeUpload(name, parsed);
  return { meta, data: annotateDataset(parsed, meta) };
}
