import { describe, expect, it } from "vitest";
import { dimensions, options, scenarios, scoreScenarioAnswers, type Submissions } from "../scenarios";

describe("宏观情景测验", () => {
  it("八种情景各有唯一编号、三个有效方向与三步解析", () => {
    expect(scenarios).toHaveLength(8);
    expect(new Set(scenarios.map(s => s.id)).size).toBe(8);
    for (const question of scenarios) {
      for (const d of dimensions) expect(options[d]).toContain(question.answer[d]);
      expect(question.explanation).toHaveLength(3);
      expect(question.explanation.every(step => step.trim().length > 15)).toBe(true);
    }
  });

  it("未提交时不将缺答计为错误", () => {
    expect(scoreScenarioAnswers({})).toEqual({
      byDimension: { bondYield: 0, fxDomestic: 0, liquidity: 0 }, results: [], completed: 0, score: 0, total: 24,
    });
  });

  it("独立统计三维得分，不受答题顺序影响，不修改输入", () => {
    const entries = Object.freeze({
      "peg-stimulus": Object.freeze({ bondYield: "下行", fxDomestic: "震荡", liquidity: "宽松" }),
      "fed-surprise": Object.freeze({ bondYield: "上行", fxDomestic: "贬值", liquidity: "宽松" }),
      "dollar-shortage": Object.freeze({ bondYield: "上行", fxDomestic: "升值", liquidity: "收紧" }),
    } as const);
    const result = scoreScenarioAnswers(entries);
    expect(result).toMatchObject({
      score: 5, completed: 3, total: 24, byDimension: { bondYield: 2, fxDomestic: 1, liquidity: 2 },
    });
    expect(result.results[0]).toEqual({
      id: "fed-surprise", score: 1, correct: { bondYield: true, fxDomestic: false, liquidity: false },
    });
    expect(scoreScenarioAnswers(entries)).toEqual(result);
  });

  it("全对与全错均完成八题，反复重算不累加", () => {
    const correct: Submissions = {}, incorrect: Submissions = {};
    for (const { id, answer } of scenarios) {
      correct[id] = answer;
      incorrect[id] = {
        bondYield: answer.bondYield === "上行" ? "下行" : "上行",
        fxDomestic: answer.fxDomestic === "升值" ? "贬值" : "升值",
        liquidity: answer.liquidity === "收紧" ? "宽松" : "收紧",
      };
    }
    expect(scoreScenarioAnswers(correct)).toMatchObject({
      score: 24, completed: 8, byDimension: { bondYield: 8, fxDomestic: 8, liquidity: 8 },
    });
    expect(scoreScenarioAnswers(incorrect)).toMatchObject({ score: 0, completed: 8 });
    expect(scoreScenarioAnswers({ ...correct, ...incorrect }).score).toBe(0);
  });
});
