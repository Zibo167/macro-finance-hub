import { describe, expect, it } from "vitest";
import { disciplineIds } from "@/types/content";
import { dimensions, options, scenarios, scoreScenarioAnswers, type Submissions } from "../scenarios";

describe("宏观情景测验", () => {
  it("两学科各八题，有唯一编号、冲击背景、三个有效方向与三步解析", () => {
    expect(scenarios).toHaveLength(16);
    expect(new Set(scenarios.map(s => s.id)).size).toBe(16);
    for (const subject of disciplineIds) {
      expect(scenarios.filter(s => s.discipline === subject)).toHaveLength(8);
    }
    for (const question of scenarios) {
      for (const text of [question.title, question.background, question.event, question.reading]) {
        expect(text.trim().length).toBeGreaterThan(0);
      }
      expect(new URL(question.source[1]).protocol).toBe("https:");
      for (const d of dimensions) expect(options[d]).toContain(question.answer[d]);
      expect(question.explanation).toHaveLength(3);
      expect(question.explanation.every(step => step.trim().length > 15)).toBe(true);
    }
  });

  it("未提交时不将缺答计为错误", () => {
    expect(scoreScenarioAnswers({})).toEqual({
      byDimension: { bondYield: 0, fxDomestic: 0, liquidity: 0 }, results: [], completed: 0, score: 0, total: 48,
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
      score: 5, completed: 3, total: 48, byDimension: { bondYield: 2, fxDomestic: 1, liquidity: 2 },
    });
    expect(result.results[0]).toEqual({
      id: "fed-surprise", score: 1, correct: { bondYield: true, fxDomestic: false, liquidity: false },
    });
    expect(scoreScenarioAnswers(entries)).toEqual(result);
  });

  it.each(scenarios)("$id 的 27 种答案组合逐项计分", ({ id, answer }) => {
    for (const bondYield of options.bondYield) {
      for (const fxDomestic of options.fxDomestic) {
        for (const liquidity of options.liquidity) {
          const response = { bondYield, fxDomestic, liquidity };
          const correct = dimensions.filter(d => response[d] === answer[d]);
          const result = scoreScenarioAnswers({ [id]: response });
          expect(result.completed).toBe(1);
          expect(result.score).toBe(correct.length);
          expect(result.results[0]).toMatchObject({ id, score: correct.length });
          for (const d of dimensions) {
            expect(result.results[0].correct[d]).toBe(correct.includes(d));
            expect(result.byDimension[d]).toBe(Number(correct.includes(d)));
          }
        }
      }
    }
  });

  it("全对与全错均完成十六题，反复重算不累加", () => {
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
      score: 48, completed: 16, byDimension: { bondYield: 16, fxDomestic: 16, liquidity: 16 },
    });
    expect(scoreScenarioAnswers(incorrect)).toMatchObject({ score: 0, completed: 16 });
    expect(scoreScenarioAnswers({ ...correct, ...incorrect }).score).toBe(0);
  });
});
