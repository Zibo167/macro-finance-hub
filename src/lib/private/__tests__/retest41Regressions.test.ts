// @vitest-environment jsdom
/**
 * 4.1 Post-Login Retest & Regression Suite
 * Exercises all synthetic cases from 01_时间间隔.json, 02_选择与区间.csv,
 * 03_变换与利差.json, and 04_界面回归.json across:
 *   - TimeIndex (TS) + samplePython (Python) parity for P1-03
 *   - Public DataDashboard ordered spread URL / reload / popstate / script for P1-04
 *   - Cloudflare Worker D1 + React PrivateWorkspace for P1-01, P1-02, P2-01, P2-02, P2-03
 */
import { spawnSync } from "node:child_process";
import { randomUUID, webcrypto } from "node:crypto";
import { readFile as readFileAsync } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DataDashboard } from "@/components/data/DataDashboard";
import { PrivateWorkspace } from "@/components/private/PrivateWorkspace";
import { formatPrivateNumber, validatePrivateDateRange } from "@/components/private/format";
import { parseDataUrlState } from "@/lib/search/links";
import type { OfficialReader } from "@/lib/official/snapshot";
import { loadMacroDataset, macroDatasets } from "@/lib/quant/datasets";
import { parseMacroCsv, type MacroRow } from "@/lib/quant/csv";
import { auditTimeIndex, prepareTimeSeries } from "@/lib/quant/timeIndex";
import { samplePython } from "@/lib/pyodide/sample";
import { handlePrivateRequest } from "../../../../scripts/cloudflare/worker.mjs";
import { PBKDF2_ITERATIONS, derivePbkdf2 } from "../../../../scripts/cloudflare/private-auth.mjs";
import { annotate } from "../../../../scripts/cloudflare/private-topics.mjs";
import { button, change, click, mount } from "@/lib/content/__tests__/dom";
import type {
  PrivateComparisonRequest, PrivateComparisonResult, PrivateOverview, PrivateSeriesDetail,
  PrivateSeriesMeta,
} from "../types";

vi.mock(import("@/components/charts/EChartsClient"), async original => ({
  ...await original(),
  EChartsClient: ({ label, option }) => createElement("div", {
    role: "img", "aria-label": label, "data-chart": JSON.stringify(option),
  }),
}));

const readOfficial: OfficialReader = path => readFileAsync(join("public", path));
const publicDatasets = await Promise.all(macroDatasets.map(meta =>
  loadMacroDataset(meta, path => readFileAsync(join("public", path), "utf8"))));
const SCHEMA_SQL = readFileSync(resolve(process.cwd(), "scripts/cloudflare/d1-schema.sql"), "utf8");

beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
});

async function typeInto(field: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function waitFor(page: HTMLElement, selector: string) {
  for (let i = 0; i < 200 && !page.querySelector(selector); i++) {
    await act(async () => { await new Promise(r => setTimeout(r, 5)); });
  }
  expect(page.querySelector(selector)).toBeTruthy();
}

// ============================================================================
// P1-03 · 01_时间间隔.json — Calendar Continuity (TS + Python Parity)
// ============================================================================
describe("P1-03 · 01_时间间隔.json 多频日历连续性与 Python 独立核验", () => {
  const pythonCmd = ["python", "python3"].find(cmd =>
    spawnSync(cmd, ["-c", "import pandas"], { timeout: 15_000 }).status === 0,
  );

  function runSamplePython(options: Record<string, unknown>) {
    const script = [
      "import json, math, pandas as pd",
      "class StatisticalBlock(ValueError):",
      "    def __init__(self, reason, code='block'):",
      "        super().__init__(reason); self.code = code",
      samplePython,
      `opts = json.loads(${JSON.stringify(JSON.stringify(options))})`,
      "try:",
      "    frame, sel = prepare_sample(opts)",
      "    print(json.dumps({'ok': True, 'selection': sel}, ensure_ascii=False))",
      "except StatisticalBlock as exc:",
      "    print(json.dumps({'ok': False, 'error': str(exc), 'code': exc.code}, ensure_ascii=False))",
    ].join("\n");
    const out = spawnSync(pythonCmd!, ["-B", "-X", "utf8", "-"], {
      input: script, encoding: "utf8", timeout: 15_000,
    });
    expect(out.status, out.stderr).toBe(0);
    return JSON.parse(out.stdout);
  }

  it("闰日和跨年周偏移按连续七日核对，显式缺值不跨期差分", () => {
    for (const { dates, expected } of [
      { dates: ["2024-02-22", "2024-03-07"], expected: ["2024-02-29"] },
      { dates: ["2024-12-25", "2024-12-31", "2025-01-08"], expected: [] },
    ]) {
      const rows = dates.map((date, i) => ({ date, values: { x: i } }));
      const calendar = { frequency: "weekly" } as const;
      const audit = auditTimeIndex(rows, ["x"], calendar);
      expect(audit.after.gaps).toEqual(expected);
      expect(audit.dateOffsetCount).toBe(expected.length ? 0 : 1);
      if (pythonCmd) {
        const py = runSamplePython({ dates, columns: ["x"], values: dates.map((_, i) => [i]),
          gapStrategy: "segmented-diff", calendar });
        expect(py.selection.audit.after).toEqual(audit.after);
        expect(py.selection.audit.dateOffsetCount).toBe(audit.dateOffsetCount);
      }
    }
    const dates = ["2025-01-03", "2025-01-06", "2025-01-07"];
    const values = [[1], [null], [5]];
    const rows = dates.map((date, i) => ({ date, values: { x: values[i][0] } }));
    const calendar = { frequency: "market_day", observationOrder: true } as const;
    const prepared = prepareTimeSeries(rows, ["x"], "segmented-diff", calendar);
    expect(prepared.audit.after.gaps).toEqual(["2025-01-06"]);
    expect(prepared.differenceSegments).toEqual([[], []]);
    if (pythonCmd) {
      const py = runSamplePython({ dates, values, columns: ["x"], gapStrategy: "segmented-diff", calendar });
      expect(py.selection.differenceSegments).toEqual([[], []]);
    }
    const mixed = { columnFrequencies: { x: "W", other: "D" } } as const;
    const weekly = prepareTimeSeries(rows, ["x"], undefined, mixed);
    expect(weekly.audit.frequency).toBe("weekly");
    expect(weekly.differenceSegments[0][0].values.x).toBe(4);
    if (pythonCmd) {
      const py = runSamplePython({ dates, values, columns: ["x"], calendar: mixed });
      expect(py.selection.differenceSegments).toEqual(weekly.differenceSegments);
    }
  }, 20_000);

  it("季度聚合识别非标准月份标签，无季末月时禁止回退为月频", () => {
    const calendar = { frequency: "quarterly" } as const;
    const dates = ["2024/12", "2025/1", "2025/2", "2025/3"];
    const rows = dates.map((date, i) => ({ date, values: { x: i } }));
    const selected = prepareTimeSeries(rows, ["x"], undefined, calendar);
    expect(selected.rows.map(r => r.date)).toEqual(["2024-Q4", "2025-Q1"]);
    expect(() => prepareTimeSeries(rows.slice(1, 3), ["x"], undefined, calendar)).toThrow("没有季末月");
    if (pythonCmd) {
      const py = runSamplePython({ calendar, columns: ["x"], dates, values: dates.map((_, i) => [i]) });
      expect(py.selection.audit.after).toEqual(selected.audit.after);
      expect(runSamplePython({ calendar, columns: ["x"], dates: dates.slice(1, 3), values: [[1], [2]] }).ok).toBe(false);
    }
  }, 20_000);

  it("D_VALID & D_GAP: 按市场交易日历跳过周末并精准标出缺失交易日", () => {
    const expectedTradingDays = ["2025-01-03", "2025-01-06", "2025-01-07", "2025-01-08"];
    const validRows: MacroRow[] = expectedTradingDays.map((date, i) => ({ date, values: { x: 100 + i } }));
    const validPrep = prepareTimeSeries(validRows, ["x"], undefined, {
      frequency: "market_day", expectedTradingDays,
    });
    expect(validPrep.audit.after.gaps).toEqual([]);
    expect(validPrep.audit.segments.map(s => s.count)).toEqual([4]);
    expect(validPrep.differenceSegments[0]).toHaveLength(3);

    const gapRows: MacroRow[] = ["2025-01-03", "2025-01-06", "2025-01-08"].map((date, i) => ({
      date, values: { x: 100 + i },
    }));
    const gapAudit = auditTimeIndex(gapRows, ["x"], { frequency: "market_day", expectedTradingDays });
    expect(gapAudit.after.gaps).toEqual(["2025-01-07"]);
    expect(gapAudit.segments.map(s => s.count)).toEqual([2, 1]);
    const gapSeg = prepareTimeSeries(gapRows, ["x"], "segmented-diff", {
      frequency: "market_day", expectedTradingDays,
    });
    expect(gapSeg.differenceSegments.reduce((s, d) => s + d.length, 0)).toBe(1);

    if (pythonCmd) {
      const pyValid = runSamplePython({
        columns: ["x"], dates: expectedTradingDays, values: validRows.map(r => [r.values.x]),
        calendar: { frequency: "market_day", expectedTradingDays },
      });
      expect(pyValid.ok).toBe(true);
      expect(pyValid.selection.audit.after.gaps).toEqual([]);
      expect(pyValid.selection.differenceSegments[0]).toHaveLength(3);

      const pyGap = runSamplePython({
        columns: ["x"], dates: gapRows.map(r => r.date), values: gapRows.map(r => [r.values.x]),
        gapStrategy: "segmented-diff",
        calendar: { frequency: "market_day", expectedTradingDays },
      });
      expect(pyGap.ok).toBe(true);
      expect(pyGap.selection.audit.after.gaps).toEqual(["2025-01-07"]);
      expect(pyGap.selection.audit.segments.map((s: { count: number }) => s.count)).toEqual([2, 1]);
      expect(pyGap.selection.differenceSegments.reduce((s: number, d: unknown[]) => s + d.length, 0)).toBe(1);
    }
  });

  it("W_VALID & W_GAP: 按统计周核对连续性（含周内节假日偏移识别，不按自然日判 6 天缺口）", () => {
    const wValidDates = ["2025-01-04", "2025-01-11", "2025-01-18", "2025-01-25"];
    const wValidRows: MacroRow[] = wValidDates.map((date, i) => ({ date, values: { w: 200 + i } }));
    const prep = prepareTimeSeries(wValidRows, ["w"], undefined, { frequency: "weekly" });
    expect(prep.audit.after.gaps).toEqual([]);
    expect(prep.audit.segments.map(s => s.count)).toEqual([4]);
    expect(prep.differenceSegments[0]).toHaveLength(3);

    const wGapDates = ["2025-01-04", "2025-01-11", "2025-01-25"];
    const wGapRows: MacroRow[] = wGapDates.map((date, i) => ({ date, values: { w: 200 + i } }));
    const gapAudit = auditTimeIndex(wGapRows, ["w"], { frequency: "weekly" });
    expect(gapAudit.after.gaps).toEqual(["2025-01-18"]);
    expect(gapAudit.segments.map(s => s.count)).toEqual([2, 1]);
    const gapSeg = prepareTimeSeries(wGapRows, ["w"], "segmented-diff", { frequency: "weekly" });
    expect(gapSeg.differenceSegments.reduce((s, d) => s + d.length, 0)).toBe(1);

    // Holiday weekday shift (Wed -> Tue -> Wed): zero false missing weeks, dateOffsetCount = 1.
    const shiftedRows: MacroRow[] = [
      { date: "2025-01-01", values: { w: 1 } },
      { date: "2025-01-08", values: { w: 2 } },
      { date: "2025-01-14", values: { w: 3 } }, // Tue shift
      { date: "2025-01-22", values: { w: 4 } },
    ];
    const shiftedAudit = auditTimeIndex(shiftedRows, ["w"], { frequency: "weekly" });
    expect(shiftedAudit.after.gapCount).toBe(0);
    expect(shiftedAudit.dateOffsetCount).toBe(1);

    if (pythonCmd) {
      const pyGap = runSamplePython({
        columns: ["w"], dates: wGapDates, values: wGapRows.map(r => [r.values.w]),
        gapStrategy: "segmented-diff", calendar: { frequency: "weekly" },
      });
      expect(pyGap.ok).toBe(true);
      expect(pyGap.selection.audit.after.gaps).toEqual(["2025-01-18"]);
      expect(pyGap.selection.audit.segments.map((s: { count: number }) => s.count)).toEqual([2, 1]);
    }
  });

  it("Q_NATIVE & M_GAP: 季度原生与月末宽表结构性空月恢复、月度真实缺口不跨期差分", () => {
    // Native quarterly labels
    const qNativeDates = ["2024-Q4", "2025-Q1", "2025-Q2", "2025-Q3"];
    const qNativeRows: MacroRow[] = qNativeDates.map((date, i) => ({ date, values: { gdp: 5 + i * 0.1 } }));
    const qPrep = prepareTimeSeries(qNativeRows, ["gdp"]);
    expect(qPrep.audit.after.gaps).toEqual([]);
    expect(qPrep.audit.segments.map(s => s.count)).toEqual([4]);
    expect(qPrep.differenceSegments[0]).toHaveLength(3);

    // Quarterly series embedded in a monthly_eom table (10 months: 4 quarter-ends + 6 structural empty months)
    const monthlyWithQ: MacroRow[] = [
      "2024-12", "2025-01", "2025-02", "2025-03", "2025-04",
      "2025-05", "2025-06", "2025-07", "2025-08", "2025-09",
    ].map(date => ({
      date,
      values: {
        gdp: ["2024-12", "2025-03", "2025-06", "2025-09"].includes(date) ? 5.2 : null,
        cpi: 0.4,
      },
    }));
    const recoveredQ = prepareTimeSeries(monthlyWithQ, ["gdp"], undefined, {
      columnFrequencies: { gdp: "Q", cpi: "M" },
    });
    expect(recoveredQ.audit.frequency).toBe("quarterly");
    expect(recoveredQ.audit.after.gaps).toEqual([]);
    expect(recoveredQ.audit.segments.map(s => s.count)).toEqual([4]);
    expect(recoveredQ.differenceSegments[0]).toHaveLength(3);
    expect(recoveredQ.audit.structuralEmptyMonths).toBe(6);

    // Mixed M + Q multivariate blocked unless explicitly aggregated to quarterly
    expect(() => prepareTimeSeries(monthlyWithQ, ["gdp", "cpi"], undefined, {
      columnFrequencies: { gdp: "Q", cpi: "M" },
    })).toThrow(/结构性空月/);
    const explicitQ = prepareTimeSeries(monthlyWithQ, ["gdp", "cpi"], undefined, {
      frequency: "quarterly", columnFrequencies: { gdp: "Q", cpi: "M" },
    });
    expect(explicitQ.audit.frequency).toBe("quarterly");
    expect(explicitQ.rows).toHaveLength(4);

    // M_GAP: zero is valid, never bridges 2025-02
    const mGapRows: MacroRow[] = [
      { date: "2024-12", values: { v: 5 } },
      { date: "2025-01", values: { v: 0 } },
      { date: "2025-03", values: { v: 3 } },
      { date: "2025-04", values: { v: 8 } },
    ];
    const mSeg = prepareTimeSeries(mGapRows, ["v"], "segmented-diff");
    expect(mSeg.audit.after.gaps).toEqual(["2025-02"]);
    expect(mSeg.audit.segments.map(s => s.count)).toEqual([2, 2]);
    expect(mSeg.differenceSegments.flat().map(r => r.values.v)).toEqual([-5, 5]);

    if (pythonCmd) {
      const pyQ = runSamplePython({
        columns: ["gdp"],
        dates: monthlyWithQ.map(r => r.date),
        values: monthlyWithQ.map(r => [r.values.gdp]),
        calendar: { columnFrequencies: { gdp: "Q", cpi: "M" } },
      });
      expect(pyQ.ok).toBe(true);
      expect(pyQ.selection.audit.frequency).toBe("quarterly");
      expect(pyQ.selection.audit.structuralEmptyMonths).toBe(6);
      expect(pyQ.selection.audit.after.gaps).toEqual([]);
    }
  });
});

// ============================================================================
// P1-04 · SWAP & ORDERED_SPREAD — Public Dashboard Ordered Spread Persistence
// ============================================================================
describe("P1-04 · SWAP 公开看板交换指标 A/B 后刷新、新标签、前进后退与复现脚本一致", () => {
  const spreadCard = (page: HTMLElement) => page.querySelector(".data-cards dd[data-negative]")?.textContent ?? "";

  async function openDashboard(url: string) {
    history.replaceState(null, "", url);
    const page = await mount(createElement(DataDashboard, { datasets: publicDatasets, officialReader: readOfficial }));
    if (url.includes("source=official")) {
      await waitFor(page, ".official-control-panel, .cn-vintage-board, .official-alert");
    }
    return page;
  }

  it("官方美债 2025 月均：交换 A/B 为 2Y−10Y (-64.23 bp, 负值占比 100%)，刷新/后退/前进与复现脚本一致", async () => {
    const startUrl = "/data/?source=official&dataset=us_treasury_history&version=hub-v2-20261229&start=2025-01&end=2025-12&spread=ust_10y_pct%2Cust_2y_pct&unit=bp&aggregation=mean";
    const page = await openDashboard(startUrl);
    expect(spreadCard(page)).toBe("+64.23 bp");
    expect(page.textContent).toContain("倒挂占比");

    await click(page.querySelector<HTMLButtonElement>('button[aria-label="交换指标 A 和 B"]')!);
    expect(spreadCard(page)).toBe("−64.23 bp");
    expect(page.textContent).toContain("负值占比");
    expect(page.textContent).toContain("100.0%");

    const swappedUrl = window.location.pathname + window.location.search;
    expect(swappedUrl).toContain("spread=ust_2y_pct%2Cust_10y_pct");
    expect(swappedUrl).toContain("aggregation=mean");
    expect(swappedUrl).toContain("start=2025-01");
    expect(swappedUrl).toContain("end=2025-12");
    expect(swappedUrl).toContain("version=hub-v2-20261229");
    expect(swappedUrl).toContain("unit=bp");

    // Simulate reload / opening copied URL in fresh tab
    const reloaded = await openDashboard(swappedUrl);
    expect(spreadCard(reloaded)).toBe("−64.23 bp");
    expect(reloaded.textContent).toContain("负值占比");
    expect(reloaded.textContent).toContain("100.0%");
    const codeText = reloaded.querySelector("details pre, details code")?.textContent ?? "";
    const encoded = codeText.match(/^source = json\.loads\((.+)\)$/m)?.[1];
    expect(encoded).toBeDefined();
    const payload = JSON.parse(JSON.parse(encoded!));
    expect(payload.metadata.spread).toMatchObject({ left: "ust_2y_pct", right: "ust_10y_pct" });

    // Simulate browser Back/Forward via popstate
    history.replaceState(null, "", startUrl);
    await act(async () => { window.dispatchEvent(new PopStateEvent("popstate")); });
    expect(spreadCard(reloaded)).toBe("+64.23 bp");
    history.replaceState(null, "", swappedUrl);
    await act(async () => { window.dispatchEvent(new PopStateEvent("popstate")); });
    expect(spreadCard(reloaded)).toBe("−64.23 bp");
  });

  it("同步回归公开中国货币试点与教学利差两条路径的交换与刷新", async () => {
    // 1. Official CN monetary vintages
    const cnStart = "/data/?source=official&dataset=cn_monetary_vintages&definition=m1_2025&asOf=2026-01-15";
    const cnPage = await openDashboard(cnStart);
    const beforeCn = spreadCard(cnPage);
    await click(cnPage.querySelector<HTMLButtonElement>('button[aria-label="交换指标 A 和 B"]')!);
    const afterCn = spreadCard(cnPage);
    expect(afterCn).not.toBe(beforeCn);
    const cnSwappedUrl = window.location.pathname + window.location.search;
    expect(cnSwappedUrl).toContain("spread=cn_m2_yoy%2Ccn_m1_yoy");
    const cnReloaded = await openDashboard(cnSwappedUrl);
    expect(spreadCard(cnReloaded)).toBe(afterCn);
    await click(button(cnReloaded, "2025-12-31（年末"));
    expect(new URLSearchParams(location.search).get("spread")).toBe("cn_m2_yoy,cn_m1_yoy");
    expect(location.search).toContain("asOf=2025-12-31");

    // 2. Simulation US-CN rates
    const simStart = "/data/?source=simulation&dataset=us_cn_rates_fx_monthly&spread=us_10y,us_2y";
    const simPage = await openDashboard(simStart);
    expect(spreadCard(simPage)).toBe("+70.0 bp");
    await click(simPage.querySelector<HTMLButtonElement>('button[aria-label="交换指标 A 和 B"]')!);
    expect(spreadCard(simPage)).toBe("−70.0 bp");
    const simSwappedUrl = window.location.pathname + window.location.search;
    expect(simSwappedUrl).toContain("spread=us_2y%2Cus_10y");
    const simReloaded = await openDashboard(simSwappedUrl);
    expect(spreadCard(simReloaded)).toBe("−70.0 bp");
  });
});

// ============================================================================
// P2-01, P2-02, P2-03 · 03_变换与利差.json — Worker D1 Backend Semantics
// ============================================================================
describe("P2-01..P2-03 · 03_变换与利差.json 云端 Worker D1 精确语义验证", () => {
  class MockD1 {
    db = new DatabaseSync(":memory:");
    constructor() { this.db.exec(SCHEMA_SQL); }
    prepare(sql: string) {
      const db = this.db;
      const mk = (params: unknown[]) => ({
        bind: (...n: unknown[]) => mk([...params, ...n]),
        first: async () => db.prepare(sql).get(...(params as (string | number | null)[])) ?? null,
        all: async () => ({ results: db.prepare(sql).all(...(params as (string | number | null)[])), success: true }),
        run: async () => ({ success: true, meta: { changes: Number(db.prepare(sql).run(...(params as (string | number | null)[])).changes) } }),
        _sql: sql, _params: params,
      });
      return mk([]);
    }
    async batch(stmts: Array<{ _sql: string; _params: unknown[] }>) {
      this.db.exec("BEGIN");
      try {
        const out = stmts.map(s => ({ success: true, meta: { changes: Number(this.db.prepare(s._sql).run(...(s._params as (string | number | null)[])).changes) } }));
        this.db.exec("COMMIT");
        return out;
      } catch (e) { this.db.exec("ROLLBACK"); throw e; }
    }
  }

  async function authedWorker() {
    const d1 = new MockD1();
    const salt = webcrypto.getRandomValues(new Uint8Array(16));
    const pw = randomUUID();
    const hash = await derivePbkdf2(pw, salt, PBKDF2_ITERATIONS);
    const hex = (b: Uint8Array) => [...b].map(v => v.toString(16).padStart(2, "0")).join("");
    await d1.prepare(
      "INSERT INTO private_auth (id, role, kdf, iterations, salt_hex, hash_hex, totp_secret, totp_last_step, profile_version, updated_at) VALUES (1, 'owner', 'pbkdf2-sha256', ?, ?, ?, NULL, NULL, 'v1', 1)",
    ).bind(PBKDF2_ITERATIONS, hex(salt), hex(hash)).run();

    const defs = [
      { code: "neg_s", name: "负基期利差", frequency: "M", unit: "百分点", recordType: "derived", pts: [["2025-01", "2025-01-31", -4], ["2025-02", "2025-02-28", -2], ["2025-03", "2025-03-31", -3]] },
      { code: "zero_s", name: "零基期环比", frequency: "M", unit: "%", recordType: "raw", pts: [["2025-01", "2025-01-31", 0], ["2025-02", "2025-02-28", 2], ["2025-03", "2025-03-31", 4]] },
      { code: "cn_10y", name: "中债 10Y", frequency: "D", unit: "%", recordType: "raw", pts: [["2025-01-29", "2025-01-29", 3.2], ["2025-01-30", "2025-01-30", 3.0]] },
      { code: "us_10y", name: "美债 10Y", frequency: "D", unit: "%", recordType: "raw", pts: [["2025-01-29", "2025-01-29", 2.9], ["2025-01-30", "2025-01-30", 2.8], ["2025-01-31", "2025-01-31", 3.1]] },
      { code: "cn_us_sp", name: "同日利差", frequency: "D", unit: "bp", recordType: "derived", pts: [["2025-01-29", "2025-01-29", 30], ["2025-01-30", "2025-01-30", 20]] },
      { code: "mid_d", name: "月中截断日频", frequency: "D", unit: "点", recordType: "raw", pts: [["2025-03-13", "2025-03-13", 6], ["2025-03-14", "2025-03-14", 7], ["2025-03-31", "2025-03-31", 19]] },
      { code: "quarter", name: "季度", frequency: "Q", unit: "", recordType: "raw", pts: [["2025-Q1", "2025-03-31", 11]] },
      { code: "pmi", name: "PMI", frequency: "M", unit: "%", recordType: "raw", pts: [["2025-02", "2025-02-28", 51]] },
    ];
    const watch = new Set<string>();
    for (const d of defs) {
      const meta = annotate({
        code: d.code, name: d.name, provider: "Choice", publisher: "合成", frequency: d.frequency,
        unit: d.unit, firstPeriod: d.pts[0][0], lastPeriod: d.pts.at(-1)![0],
        validCount: d.pts.length, gapSlots: 0, notes: "", batch: null, recordType: d.recordType,
      }, watch);
      await d1.prepare("INSERT INTO private_catalog (code, record_type, meta_json) VALUES (?, ?, ?)")
        .bind(d.code, d.recordType, JSON.stringify({ ...meta, caveats: ["旧目录注释"] })).run();
      await d1.prepare("INSERT INTO private_series_chunks (code, chunk_idx, points_json) VALUES (?, 0, ?)")
        .bind(d.code, JSON.stringify(d.pts)).run();
    }
    await d1.prepare("INSERT INTO private_meta (key, value) VALUES ('snapshot_ready', '1')").run();

    const jar = new Map<string, string>();
    const addCookies = (r: Response) => {
      for (const line of r.headers.getSetCookie()) {
        const [pair] = line.split(";");
        const eq = pair.indexOf("=");
        jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
      }
    };
    const call = (path: string, method = "GET", csrf = "", body?: unknown) => {
      const h = new Headers({ "Sec-Fetch-Site": "same-origin" });
      if (method === "POST") { h.set("Origin", "https://macro.zibo-zhou.top"); h.set("Content-Type", "application/json"); }
      if (csrf) h.set("X-Private-CSRF", csrf);
      if (jar.size) h.set("Cookie", [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; "));
      return handlePrivateRequest(new Request(`https://macro.zibo-zhou.top/api/private${path}`, {
        method, headers: h, body: typeof body === "string" ? body : body ? JSON.stringify(body) : undefined,
      }), { PRIVATE_DB: d1, PRIVATE_HOST: "macro.zibo-zhou.top" });
    };
    const pre = await call("/auth/session"); addCookies(pre);
    const { csrfToken } = await pre.json();
    const login = await call("/auth/login", "POST", csrfToken, { password: pw }); addCookies(login);
    const owner = await login.json();
    return (body: Record<string, unknown> | string) => call("/compare", "POST", owner.csrfToken, body);
  }

  it("旧目录单位、共同有效基期、月中季末截断和请求校验与 Python 一致", async () => {
    const compare = await authedWorker();
    expect((await compare('{"codes":["zero_s"],"end":"2025-01","end":"2025-02"}')).status).toBe(400);
    for (const extra of [
      { normalize: null }, { excludeIncompleteMonth: null }, { start: "2025-12", end: "2025-01" },
      { transform: "delta", baseMode: "custom" },
      { transform: "index100", baseMode: "custom", basePeriod: "2025-02-29" },
    ]) {
      expect((await compare({ codes: ["zero_s"], ...extra })).status).toBe(400);
    }
    const common: PrivateComparisonResult = await (await compare({
      codes: ["zero_s", "pmi"], transform: "delta", baseMode: "common_first",
    })).json();
    expect(common.rows.map(r => r.values.zero_s)).toEqual([-2, 0, 2]);
    expect(common.columnMeta?.pmi.basePeriod).toBe("2025-02");
    expect(common.series[1].meta.unit).toBe("%");
    expect(common.series[1].meta.caveats.join("")).toContain("扩散指数");
    const cut: PrivateComparisonResult = await (await compare({
      codes: ["mid_d", "quarter"], align: "monthly_eom", end: "2025-03-14",
    })).json();
    expect(cut.rows[0]).toMatchObject({ values: { mid_d: 7, quarter: null }, asOf: "2025-03-14" });
    expect(cut.series[1].meta.unit).toBe("");
    expect(cut.series[1].meta.caveats.join("")).toContain("留空");
  });

  it("NEGATIVE_BASE & ZERO_BASE: 负基期提示翻转且支持较基期变化；零基期禁止静默换期", async () => {
    const compare = await authedWorker();

    // NEGATIVE_BASE in delta mode -> [0, 2, 1] preserving direction & unit
    const negDelta: PrivateComparisonResult = await (await compare({
      codes: ["neg_s"], align: "exact", transform: "delta",
    })).json();
    expect(negDelta.rows.map(r => r.values.neg_s)).toEqual([0, 2, 1]);
    expect(negDelta.columnMeta?.neg_s.displayUnit).toBe("百分点");

    // NEGATIVE_BASE in index100 mode -> [100, 50, 75] WITH explicit negative_base flip warning
    const negIdx: PrivateComparisonResult = await (await compare({
      codes: ["neg_s"], align: "exact", transform: "index100", normalize: true,
    })).json();
    expect(negIdx.rows.map(r => r.values.neg_s)).toEqual([100, 50, 75]);
    expect(negIdx.columnMeta?.neg_s.status).toBe("negative_base");
    expect(negIdx.columnMeta?.neg_s.directionFlipped).toBe(true);
    expect(negIdx.warnings.some(w => w.includes("翻转"))).toBe(true);

    // ZERO_BASE in index100 mode -> MUST NOT silently rebase to 2025-02; values null + suggestedBasePeriod = 2025-02
    const zeroIdx: PrivateComparisonResult = await (await compare({
      codes: ["zero_s"], align: "exact", transform: "index100", normalize: true,
    })).json();
    expect(zeroIdx.columnMeta?.zero_s.status).toBe("zero_base");
    expect(zeroIdx.columnMeta?.zero_s.basePeriod).toBeNull();
    expect(zeroIdx.columnMeta?.zero_s.suggestedBasePeriod).toBe("2025-02");
    expect(zeroIdx.rows.every(r => r.values.zero_s === null)).toBe(true);

    // Explicit custom base 2025-02 succeeds cleanly
    const zeroCustom: PrivateComparisonResult = await (await compare({
      codes: ["zero_s"], align: "exact", transform: "index100", baseMode: "custom", basePeriod: "2025-02",
    })).json();
    expect(zeroCustom.columnMeta?.zero_s.status).toBe("ok");
    expect(zeroCustom.columnMeta?.zero_s.basePeriod).toBe("2025-02");
    expect(zeroCustom.rows.map(r => r.values.zero_s)).toEqual([0, 100, 200]);
  });

  it("COMMON_DATE & MID_MONTH: 标注跨市场实际观测日、切换最后共同日、标记并可排除未完整月", async () => {
    const compare = await authedWorker();

    // Independent EOM preserves same-date spread (20 bp) and exposes actual obsDates (01-30 vs 01-31)
    const indep: PrivateComparisonResult = await (await compare({
      codes: ["cn_10y", "us_10y", "cn_us_sp"], align: "monthly_eom", eomMode: "independent_eom",
    })).json();
    expect(indep.rows[0].obsDates).toEqual({
      cn_10y: "2025-01-30", us_10y: "2025-01-31", cn_us_sp: "2025-01-30",
    });
    expect(indep.rows[0].dateMismatch).toBe(true);
    expect(indep.rows[0].values).toEqual({ cn_10y: 3.0, us_10y: 3.1, cn_us_sp: 20 });

    // Last common date aligns all daily legs to 2025-01-30 -> (3.0 - 2.8) * 100 = +20 bp
    const common: PrivateComparisonResult = await (await compare({
      codes: ["cn_10y", "us_10y", "cn_us_sp"], align: "monthly_eom", eomMode: "last_common_date",
    })).json();
    expect(common.rows[0].obsDates).toEqual({
      cn_10y: "2025-01-30", us_10y: "2025-01-30", cn_us_sp: "2025-01-30",
    });
    expect(common.rows[0].values).toEqual({ cn_10y: 3.0, us_10y: 2.8, cn_us_sp: 20 });

    // MID_MONTH cutoff 2025-03-14 -> value = 7, asOf = 2025-03-14, partial = true; excluded when toggle on
    const mid: PrivateComparisonResult = await (await compare({
      codes: ["mid_d"], align: "monthly_eom", end: "2025-03-14",
    })).json();
    expect(mid.rows).toHaveLength(1);
    expect(mid.rows[0].values.mid_d).toBe(7);
    expect(mid.rows[0].asOf).toBe("2025-03-14");
    expect(mid.rows[0].partial).toBe(true);

    const midExcluded: PrivateComparisonResult = await (await compare({
      codes: ["mid_d"], align: "monthly_eom", end: "2025-03-14", excludeIncompleteMonth: true,
    })).json();
    expect(midExcluded.rows).toHaveLength(0);
  });
});

// ============================================================================
// P1-01, P1-02, P2-03 · 02_选择与区间.csv & 04_界面回归.json (RANGE, TARGET, META, DATE_ERROR)
// ============================================================================
describe("P1-01, P1-02, P2-03 · 02_选择与区间.csv 与 04_界面回归.json 前端交互回归", () => {
  // Build the exact 36-row x 8-column synthetic monthly wide table matching 02_选择与区间.csv
  const csvLines = ["date,s1,s2,s3,s4,s5,s6,s7,s8"];
  for (let i = 0; i < 36; i++) {
    const year = 2024 + Math.floor(i / 12);
    const month = String((i % 12) + 1).padStart(2, "0");
    csvLines.push(
      `${year}-${month},${1000 + i},${i % 5},${5 + i},${34 - i},${i * i},${10 + (i % 2)},${7000 + i},${100 - i}`,
    );
  }
  const wide = parseMacroCsv(csvLines.join("\n"));
  it("日期校验与服务端一致，负零和空值分开显示", () => {
    for (const value of ["2025/01", "2025-1", "2025-02-29", "0000-01", "2025-q1"]) {
      expect(validatePrivateDateRange(value, "").valid).toBe(false);
    }
    expect(validatePrivateDateRange("2024-02-29", "2024-Q1").valid).toBe(true);
    expect(parseDataUrlState("source=official&dataset=us_treasury_history&start=0000-01").status).toBe("invalid");
    expect(formatPrivateNumber(-0)).toBe("0");
    expect(formatPrivateNumber(-0.000001)).toBe("0");
    expect(formatPrivateNumber(null)).toBe("—");
  });
  const eightMetas: PrivateSeriesMeta[] = wide.columns.map(code => ({
    code, name: `虚拟指标_${code}`, frequency: "M", unit: "%", recordType: "raw", sourceKind: "private",
    firstPeriod: "2024-01", lastPeriod: "2026-12", validCount: 36, gapSlots: 0,
    provider: "合成", publisher: "测试", notes: "", batch: null, pointInTimeReady: false,
    topics: ["china_macro", "comparison", "econometrics"], caveats: ["事后测试"],
  }));

  function filterWide(codes: string[], start?: string, end?: string, transform: "raw" | "delta" | "index100" = "raw"): PrivateComparisonResult {
    const rows = wide.rows.filter(r => (!start || r.date >= start) && (!end || r.date <= end));
    const series = codes.map(code => {
      const meta = eightMetas.find(m => m.code === code)!;
      const base = rows[0]?.values[code] ?? null;
      const observations = rows.map(r => {
        const raw = r.values[code];
        const value = transform === "index100" && base ? (raw! / base) * 100
          : transform === "delta" && base !== null ? raw! - base : raw;
        return { period: r.date, obsDate: `${r.date}-28`, value, publishDate: null, flags: "" };
      });
      return { meta, observations };
    });
    return {
      align: "monthly_eom",
      normalized: transform === "index100",
      transform,
      baseMode: "first_valid",
      eomMode: "independent_eom",
      excludeIncompleteMonth: false,
      columnMeta: Object.fromEntries(codes.map(code => {
        const base = rows[0]?.values[code] ?? null;
        return [code, {
          basePeriod: rows[0]?.date ?? null, baseValue: base, requestedBasePeriod: rows[0]?.date ?? null,
          status: "ok" as const, directionFlipped: false, suggestedBasePeriod: null,
          originalUnit: "%", displayUnit: transform === "index100" ? "基期=100" : "%", transform,
        }];
      })),
      series,
      rows: rows.map((r, idx) => ({
        period: r.date,
        values: Object.fromEntries(codes.map((code, ci) => [code, series[ci].observations[idx].value])),
        obsDates: Object.fromEntries(codes.map(code => [code, `${r.date}-28`])),
        asOf: `${r.date}-28`,
        partial: false,
        dateMismatch: false,
      })),
      warnings: [],
    };
  }

  async function mountSyntheticWorkspace() {
    const compareRequests: PrivateComparisonRequest[] = [];
    const watch16 = Array.from({ length: 16 }, (_, i) => ({
      ...eightMetas[i % 8], code: `watch_${i}`,
    }));
    const ov: PrivateOverview = {
      month: null,
      availableMonths: ["2026-12", "2025-12", "2024-12"],
      items: watch16.map((m, i) => ({
        position: i + 1, code: m.code, market: "测试", label: m.name, displayUnit: "%",
        period: "2026-12", value: 1, previousPeriod: "2026-11", previousCalendarMonth: 1, pointInTimeReady: false,
      })),
    };
    const http = vi.fn(async (path: string, init?: RequestInit) => {
      const { pathname, searchParams } = new URL(path, location.origin);
      if (pathname === "/api/private/health") {
        return Response.json({ service: "macro-private-v3", configured: true, authConfigured: true, snapshotReady: true });
      }
      if (pathname === "/api/private/auth/session") {
        return Response.json({ authenticated: true, role: "owner", csrfToken: randomUUID(), idleTimeout: 900, absoluteTimeout: 28800 });
      }
      if (pathname === "/api/private/overview") return Response.json(ov);
      if (pathname === "/api/private/catalog") return Response.json({ items: eightMetas });
      if (pathname === "/api/private/series") {
        const code = searchParams.get("code")!;
        const start = searchParams.get("start") ?? undefined;
        const end = searchParams.get("end") ?? undefined;
        const cmp = filterWide([code], start, end);
        const d: PrivateSeriesDetail = {
          meta: cmp.series[0].meta,
          observations: cmp.series[0].observations,
          gaps: { gapSlots: 0, missingPeriods: [] },
          stats: { count: cmp.rows.length, validCount: cmp.rows.length, latest: 1, prev: 1, min: 0, max: 10, mean: 5, stdDev: 1, p25: 1, median: 5, p75: 9, latestPercentile: 50 },
        };
        return Response.json(d);
      }
      if (pathname === "/api/private/compare") {
        const req: PrivateComparisonRequest = JSON.parse(String(init?.body));
        compareRequests.push(req);
        return Response.json(filterWide([...req.codes], req.start, req.end, req.transform ?? (req.normalize ? "index100" : "raw")));
      }
      return new Response(null, { status: 404 });
    });
    vi.stubGlobal("fetch", http);
    const ui = await mount(createElement(PrivateWorkspace));
    return { ui, compareRequests };
  }

  it("TARGET & RANGE & META & DATE_ERROR: 保留 8 列与 s7 目标、保留 2025 区间不扩全历史、移除目标停用运行、返回对比保留设置、拦截反向日期", async () => {
    const { ui, compareRequests } = await mountSyntheticWorkspace();
    const nav = ui.querySelector<HTMLElement>(".private-sidebar")!;
    await click(button(nav, "多指标对比"));

    // Add all 8 columns s1..s8
    const searchInput = ui.querySelector<HTMLInputElement>('input[aria-label="搜索并添加对比指标"]')!;
    for (const code of ["s1", "s2", "s3", "s4", "s5", "s6", "s7", "s8"]) {
      await typeInto(searchInput, code);
      await click(button(ui.querySelector<HTMLElement>(".private-picker-results")!, `虚拟指标_${code}`));
    }

    // DATE_ERROR: reversed dates 2025-12 -> 2025-01 MUST NOT clear table or fire failing API request
    const startInput = ui.querySelector<HTMLInputElement>('input[aria-label="对比起始期"]')!;
    const endInput = ui.querySelector<HTMLInputElement>('input[aria-label="对比结束期"]')!;
    const reqCountBefore = compareRequests.length;
    await typeInto(startInput, "2025-12");
    await typeInto(endInput, "2025-01");
    await click(button(ui, "应用区间"));
    expect(ui.querySelector('[role="alert"]')?.textContent).toContain("起始期不能晚于结束期");
    expect(compareRequests.length).toBe(reqCountBefore);
    expect(ui.querySelector('[aria-label="多指标对齐明细表"]')).toBeTruthy();

    // Fix date range to 2025-01..2025-12 and switch to 基期 = 100 (META)
    await typeInto(startInput, "2025-01");
    await typeInto(endInput, "2025-12");
    await click(button(ui, "应用区间"));
    await click(button(ui, "基期 = 100"));
    expect(compareRequests.at(-1)).toMatchObject({
      codes: ["s1", "s2", "s3", "s4", "s5", "s6", "s7", "s8"],
      start: "2025-01", end: "2025-12", transform: "index100", normalize: true,
    });

    // Send 12 periods x 8 columns to Econometrics
    await click(button(ui, "将当前对齐数据送入计量分析"));
    expect(ui.querySelector(".private-source-strip")?.textContent).toContain("12 期 × 8 列");
    expect(ui.querySelector(".private-source-strip")?.textContent).toContain("2025-01 至 2025-12");
    expect(ui.textContent).toContain("基期指数（=100），未差分");

    // Select 7th column s7 as ADF target
    const targetSelect = Array.from(ui.querySelectorAll<HTMLSelectElement>("select"))
      .find(s => s.closest("label")?.textContent?.includes("目标变量"))!;
    await change(targetSelect, "s7");
    expect(targetSelect.value).toBe("s7");

    // Reload without changing settings -> MUST keep 8 columns, 12 months (2025-01..2025-12), and target s7!
    await click(button(ui, "载入所选指标建模"));
    expect(compareRequests.at(-1)).toMatchObject({
      codes: ["s1", "s2", "s3", "s4", "s5", "s6", "s7", "s8"],
      start: "2025-01", end: "2025-12",
    });
    expect(ui.querySelector(".private-source-strip")?.textContent).toContain("12 期 × 8 列");
    const targetAfterReload = Array.from(ui.querySelectorAll<HTMLSelectElement>("select"))
      .find(s => s.closest("label")?.textContent?.includes("目标变量"))!;
    expect(targetAfterReload.value).toBe("s7");
    // 12 periods < 27 ADF threshold -> run button disabled!
    expect(button(ui, "运行模型").disabled).toBe(true);

    // Remove s7 chip and reload -> MUST prompt re-selection and NOT silently switch to s1!
    await click(button(ui.querySelector<HTMLElement>('[aria-label="待载入数据列清单"]')!, "虚拟指标_s7"));
    await click(button(ui, "载入所选指标建模"));
    expect(ui.textContent).toContain("请重新选择目标变量");
    const targetAfterRemove = Array.from(ui.querySelectorAll<HTMLSelectElement>("select"))
      .find(s => s.closest("label")?.textContent?.includes("目标变量"))!;
    expect(targetAfterRemove.value).toBe("");
    expect(button(ui, "运行模型").disabled).toBe(true);

    // Explicit full-history load requires confirmation before expanding 12 -> 36 periods
    await click(button(ui, "加载全历史"));
    expect(ui.textContent).toContain("确认替换为全历史样本");
    await click(button(ui, "确认加载全历史"));
    expect(ui.querySelector(".private-source-strip")?.textContent).toContain("36 期 × 7 列");
    expect(ui.querySelector<HTMLSelectElement>('select[aria-label="目标变量"]')?.value).toBe("");
    expect(button(ui, "运行模型").disabled).toBe(true);

    // Return to Comparison -> MUST retain 2025-01..2025-12 range and 基期 = 100 mode!
    await click(button(ui, "返回多指标对比（保留设置）"));
    expect(ui.querySelector<HTMLInputElement>('input[aria-label="对比起始期"]')?.value).toBe("2025-01");
    expect(ui.querySelector<HTMLInputElement>('input[aria-label="对比结束期"]')?.value).toBe("2025-12");
    expect(button(ui, "基期 = 100").getAttribute("aria-pressed")).toBe("true");
    // Transformed CSV export option is offered alongside default raw export
    expect(ui.textContent).toContain("导出原值对比 CSV");
    expect(ui.textContent).toContain("导出当前变换 CSV");
  });

  it("P0-01 & P1-03：工作台复现元数据记录真实快照ID、内容哈希、提取时间、截止口径与筛选参数", async () => {
    const { toPrivateWorkbenchSource } = await import("../workbenchAdapter");
    const prepared = toPrivateWorkbenchSource(
      {
        cutoffMode: "strict_obs_date",
        cutoffMeta: {
          mode: "strict_obs_date",
          unknownObsDatePolicy: "conservative_period_bounds",
          excludedByCutoffCount: 2,
          excludedUnknownObsDateCount: 1,
          pointInTimeReady: false,
        },
        snapshot: {
          snapshotId: "snap-20261230-abcdef123456",
          contentDigest: "a".repeat(64),
          extractedAt: "2026-12-30T08:15:00Z",
        },
        align: "monthly_eom",
        normalized: false,
        transform: "delta",
        baseMode: "custom",
        eomMode: "last_common_date",
        excludeIncompleteMonth: true,
        series: [{
          meta: {
            code: "cn_10y", name: "中债10Y", recordType: "raw", sourceKind: "private",
            provider: "Choice", publisher: "中债", frequency: "D", unit: "%",
            firstPeriod: "2025-01-02", lastPeriod: "2025-03-14", validCount: 3, gapSlots: 0,
            notes: "", batch: 1, pointInTimeReady: false, caveats: [], topics: ["rates_credit"],
          },
          observations: [
            { period: "2025-01", obsDate: "2025-01-30", value: 0, publishDate: null, flags: "" },
            { period: "2025-02", obsDate: "2025-02-28", value: 0.2, publishDate: null, flags: "" },
          ],
        }],
        rows: [
          { period: "2025-01", values: { cn_10y: 0 }, obsDates: { cn_10y: "2025-01-30" }, publishDates: { cn_10y: null } },
          { period: "2025-02", values: { cn_10y: 0.2 }, obsDates: { cn_10y: "2025-02-28" }, publishDates: { cn_10y: null } },
        ],
        warnings: [],
      },
      undefined,
      {
        start: "2025-01-01",
        end: "2025-03-14",
        baseMode: "custom",
        basePeriod: "2025-01",
        eomMode: "last_common_date",
        excludeIncompleteMonth: true,
      },
    );
    const meta = prepared.data.metadata!;
    expect(meta.version).toBe("snap-20261230-abcdef123456@aaaaaaaaaaaa");
    expect(meta.snapshotId).toBe("snap-20261230-abcdef123456");
    expect(meta.contentHash).toBe("a".repeat(64));
    expect(meta.retrievedAt).toBe("2026-12-30T08:15:00Z");
    expect(meta.point_in_time).toBe("unverified");
    expect(meta.parameters).toMatchObject({
      cutoffMode: "strict_obs_date",
      snapshotId: "snap-20261230-abcdef123456",
      snapshotDigest: "a".repeat(64),
      extractedAt: "2026-12-30T08:15:00Z",
      filterStart: "2025-01-01",
      filterEnd: "2025-03-14",
      baseMode: "custom",
      basePeriod: "2025-01",
      eomMode: "last_common_date",
      excludeIncompleteMonth: 1,
    });
  });
});
