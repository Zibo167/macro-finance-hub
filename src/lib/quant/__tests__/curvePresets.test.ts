import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  articleCurveHref, articleCurvePreset, curveCsv, curveReproductionCode, parseCurvePreset,
} from "../curvePresets";
import { readMetadata } from "../metadata";
import {
  classifyCurveSlope, compareCurveSlope, policyPresets, simulateCentralBankPolicy, steadyPolicy,
  type CurveResult,
} from "../monetary";

const steady = simulateCentralBankPolicy(steadyPolicy);

describe("利率文章表 1 与政策情景", () => {
  it("直接使用文章参数，六行即期和远期与文稿一致，利差从未舍入值算出", () => {
    const article = readFileSync("content/monetary/interest-rates-and-yield-curve.mdx", "utf8");
    const { params, curve, metadata, spreadBps } = articleCurvePreset;
    expect(params).toEqual({ beta0: 0.042, beta1: -0.016, beta2: 0.014, lambda: 1.8 });
    expect(metadata).toMatchObject({
      kind: "article", label: "文章模型 · 零息即期 · 固定参数", parameters: params,
      sample: null, observationDate: null,
    });
    for (const tau of [0.25, 1, 2, 5, 10, 30]) {
      const point = curve[tau * 4 - 1];
      expect(point.tau).toBe(tau);
      const tenor = tau < 1 ? "3M" : `${tau}Y`;
      expect(article).toContain(`["${tenor}", "${(100 * point.yield).toFixed(6)}%", "${(100 * point.forward).toFixed(6)}%"]`);
    }
    expect(spreadBps).toBeCloseTo(54.03423300554037, 10);
    expect(spreadBps.toFixed(2)).toBe("54.03");
    expect(article).toContain(`"${spreadBps.toFixed(6)} bp"`);
  });

  it("查询参数只能启用独立预设，重复或未知预设回退到原操演", () => {
    const link = new URL(articleCurveHref, "https://example.org");
    expect(link.pathname).toBe("/sandbox/");
    expect(parseCurvePreset(link.search)).toBe(articleCurvePreset);
    link.searchParams.set("beta0", "1");
    expect(parseCurvePreset(link.searchParams)?.params.beta0).toBe(0.042);
    link.searchParams.append("preset", articleCurvePreset.id);
    expect(parseCurvePreset(link.searchParams)).toBeNull();
    expect(parseCurvePreset("?preset=unknown")).toBeNull();
    expect(parseCurvePreset("")).toBeNull();
  });

  it("基准稳健保留原政策校准，自定义输入和其他情景不冒用标签", () => {
    expect(steady.spreadBps).toBeCloseTo(70.24471727451846, 10);
    expect(steady.spreadBps.toFixed(1)).toBe("70.2");
    expect(steady.metadata).toMatchObject({
      kind: "policy", label: "政策情景 · 零息即期 · 基准稳健",
      parameters: { ...steady.params, ...steadyPolicy, termPremium: 0.008, curvatureWeight: 0.6 },
    });
    for (const [name, input] of policyPresets) {
      expect(simulateCentralBankPolicy({ ...input }).metadata.label).toContain(name);
    }
    expect(simulateCentralBankPolicy({ ...steadyPolicy, lambda: 2 }).metadata.label).toContain("自定义");
    expect(steady.params).not.toEqual(articleCurvePreset.params);
  });

  it("静态档位采用形容词，动态方向及差额必须相对明确基期", () => {
    expect([-1, 0, 24.99, 25, 99.99, 100].map(classifyCurveSlope))
      .toEqual(["倒挂", "较平坦", "较平坦", "正常", "正常", "较陡峭"]);
    const baseline = { label: "2025-11", spreadBps: 52 };
    expect(compareCurveSlope(70, baseline)).toEqual({ baseline, changeBps: 18, direction: "走陡" });
    expect(compareCurveSlope(33, baseline)).toEqual({ baseline, changeBps: -19, direction: "走平" });
    expect(compareCurveSlope(52, baseline).direction).toBe("不变");
    expect(compareCurveSlope((2.46 - 1.21) * 100, { label: "2016-12", spreadBps: (2.45 - 1.20) * 100 }))
      .toMatchObject({ changeBps: 0, direction: "不变" });
    expect(compareCurveSlope((4.51 - 4.89) * 100, { label: "2022-10", spreadBps: (4.10 - 4.48) * 100 }))
      .toMatchObject({ changeBps: 0, direction: "不变" });
    expect(compareCurveSlope(52.0001, baseline).direction).toBe("走陡");
    expect(() => compareCurveSlope(70, { ...baseline, label: " " })).toThrow(/基期/);
    expect(() => compareCurveSlope(NaN, baseline)).toThrow(RangeError);
    expect(() => classifyCurveSlope(Infinity)).toThrow(RangeError);
  });
});

const python = ["python", "python3"].find(command =>
  spawnSync(command, ["-c", "import sys; sys.exit(sys.version_info.major != 3)"]).status === 0);

const curves = [articleCurvePreset, steady, simulateCentralBankPolicy(policyPresets[3][1])];
describe.each(curves)("$metadata.label 曲线导出", result => {
  it("期限截面 CSV 保留口径、未舍入利差和全部数值，复现脚本嵌入同一元数据", () => {
    const { metadata, csv } = readMetadata(curveCsv(result));
    expect(metadata).toEqual(result.metadata);
    for (const key of Object.keys(result.metadata.parameters)) expect(metadata?.units[key]).toBeTruthy();
    const [note, header, ...rows] = csv.split("\r\n");
    expect(note).toBe(`# 10Y−2Y (bp) = ${result.spreadBps}`);
    expect(header).toBe("tau,yield,forward");
    expect(rows.map(row => row.split(",").map(Number))).toEqual(
      result.curve.map(point => [point.tau, point.yield, point.forward]));
    const script = curveReproductionCode(result);
    expect(script).toContain(JSON.stringify(JSON.stringify(result.metadata)).slice(1, -1));
    expect(script.includes('params["policyRate"]')).toBe(result.metadata.kind === "policy");
    expect(script).toContain('(point(10)["yield"] - point(2)["yield"]) * 10000');
  });

  it.skipIf(!python)("Python 标准库复算 120 个期限及 10Y−2Y 利差", () => {
    if (!python) return;
    const run = spawnSync(python, ["-X", "utf8", "-"], {
      input: curveReproductionCode(result), encoding: "utf8",
    });
    expect(run.status, run.stderr).toBe(0);
    const output: Pick<CurveResult, "metadata" | "spreadBps" | "curve"> = JSON.parse(run.stdout);
    expect(output.metadata).toEqual(result.metadata);
    expect(output.spreadBps).toBeCloseTo(result.spreadBps, 10);
    expect(output.curve).toHaveLength(120);
    result.curve.forEach((point, i) => {
      expect(output.curve[i].tau).toBe(point.tau);
      expect(output.curve[i].yield).toBeCloseTo(point.yield, 12);
      expect(output.curve[i].forward).toBeCloseTo(point.forward, 12);
    });
  });
});
