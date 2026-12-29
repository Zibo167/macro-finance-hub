import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
  articleCurvePreset, curveCsv, curveReproductionCode, parseCurveState, policyControls, resolveCurveState,
  serializeCurveState, sliderScale,
} from "../curvePresets";
import { readMetadata } from "../metadata";
import { policyPresets, steadyPolicy, type CurveResult } from "../monetary";

const custom = { ...steadyPolicy, policyRate: -0.0015, outputGap: 0.03, monetaryBase: 12 };
const query = serializeCurveState({ preset: null, input: custom });

describe("F1 预设、白名单和复现", () => {
  it("文章参数不可被地址覆盖，政策 ID 稳定，刷新后的导出与当前结果一致", () => {
    const article = parseCurveState("?preset=article-table-1&lambda=100");
    expect(article.activeCurve).toBe(articleCurvePreset);
    expect(serializeCurveState(article)).toBe("?preset=article-table-1");
    expect(article.activeCurve.spreadBps.toFixed(2)).toBe("54.03");
    expect(policyPresets.map(([, , id]) => id)).toEqual(["steady", "hike", "rrr-cut", "stagflation"]);
    for (const [label, input, preset] of policyPresets) {
      const state = resolveCurveState({ preset });
      expect(state.query).toBe(`?preset=${preset}`);
      const restored = parseCurveState(new URLSearchParams(serializeCurveState(state)));
      expect(restored.status).toBe("resolved");
      expect(restored.input).toEqual(input);
      expect(restored.activeCurve.metadata.label).toContain(label);
      expect(restored.activeCurve).toEqual(state.policyResult);
      expect(readMetadata(curveCsv(restored.activeCurve)).metadata?.parameters).toMatchObject(input);
      expect(curveReproductionCode(restored.activeCurve)).toBe(curveReproductionCode(state.activeCurve));
    }
    expect(parseCurveState("?preset=steady").activeCurve.spreadBps.toFixed(1)).toBe("70.2");
    expect(parseCurveState("")).toMatchObject({ status: "default", preset: "hike" });
  });

  it("只允许公开数值参与模拟和序列化，剔除旧预设、路径、额外系数、凭据和私有文件内容", () => {
    const input = { ...custom, file: "C:/private/a.csv", token: "private-key", rows: "private-rows", lambda: 50 };
    const state = resolveCurveState({ preset: null, input });
    const params = new URLSearchParams(state.query);
    expect([...params.keys()]).toEqual(policyControls.map(control => control[5]));
    expect(params.get("policyRatePct")).toBe("-0.15");
    expect(params.get("monetaryBaseTn")).toBe("12");
    expect(params.has("preset")).toBe(false);
    expect(state.input).toEqual(custom);
    expect(curveReproductionCode(state.activeCurve)).not.toContain("private");
    expect(state.activeCurve.params.lambda).toBe(1.8);
    expect(serializeCurveState(parseCurveState(query + "&token=secret&path=/tmp/foo"))).toBe(query);
    expect(parseCurveState(query)).toEqual(state);
    const coincident = parseCurveState(serializeCurveState({ preset: null, input: steadyPolicy }));
    expect(coincident.preset).toBeNull();
    expect(coincident.activeCurve.metadata.label).toContain("自定义");
  });

  it("遍历各滑块边界和量纲，越界时整个情景回退而不混用局部参数", () => {
    for (const [key, , min, max, step] of policyControls) {
      for (const value of [min, max, min + step]) {
        const input = { ...steadyPolicy, [key]: value / sliderScale(key) };
        const state = parseCurveState(serializeCurveState({ preset: null, input }));
        expect(state.status).toBe("resolved");
        expect(state.input[key]).toBeCloseTo(input[key], 12);
      }
      for (const value of [min - step, max + step, min + step / 2, NaN, Infinity]) {
        const input = { ...steadyPolicy, [key]: value / sliderScale(key) };
        expect(resolveCurveState({ preset: null, input })).toMatchObject({ status: "fallback", preset: "hike" });
      }
    }
  });

  it.each([
    "?preset=unknown", "?preset=steady&preset=hike", "?policyRatePct=2.75", "?policyRate=2.75",
    query + "&preset=article-table-1",
    query + "&outputGapPct=1", ...["", "3%", "2e1", "0x4", "-0.16", "Infinity", "3bp", " 2"].map(value =>
      query.replace("policyRatePct=-0.15", "policyRatePct=" + value)),
  ])("非法链接安全回退并明确标记 %s", invalid => {
    const state = parseCurveState(invalid);
    expect(state.status).toBe("fallback");
    expect(state.guidance).toContain("已恢复");
    expect(state.query).toBe("?preset=hike");
    expect(state.activeCurve).toEqual(parseCurveState("?preset=hike").activeCurve);
  });

  it("独立 Python 从自定义链接复算全部期限及利差", () => {
    const state = parseCurveState(query);
    const run = spawnSync("python", ["-X", "utf8", "-"], {
      input: curveReproductionCode(state.activeCurve), encoding: "utf8",
    });
    expect(run.status, run.stderr).toBe(0);
    const result: Pick<CurveResult, "curve" | "spreadBps" | "metadata"> = JSON.parse(run.stdout);
    expect(result.spreadBps).toBeCloseTo(state.activeCurve.spreadBps, 10);
    expect(result.metadata).toEqual(readMetadata(curveCsv(state.activeCurve)).metadata);
    expect(result.curve).toHaveLength(120);
    result.curve.forEach((point, i) => {
      expect(point.yield).toBeCloseTo(state.activeCurve.curve[i].yield, 12);
      expect(point.forward).toBeCloseTo(state.activeCurve.curve[i].forward, 12);
    });
  });
});
