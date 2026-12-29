import Link from "next/link";
import { useRef, useState } from "react";
import { ArrowRight, ArrowUpRight, Check, X } from "lucide-react";
import {
  dimensions, options, scenarios, scoreScenarioAnswers,
  type Dimension, type ScenarioAnswers, type ScenarioId, type Submissions,
} from "@/lib/quant/scenarios";
import { ResetButton } from "./Controls";

const labels = { bondYield: "国债收益率", fxDomestic: "本币汇率", liquidity: "广义流动性" };
const advice = {
  bondYield: "分开判断政策预期与期限溢价，再比较短端和长端。",
  fxDomestic: "先确定本币和标价方向，再比较利差、避险与干预的影响。",
  liquidity: "检查央行是否冲销，并区分银行准备金和企业可获得的信贷。",
};

export function ScenarioQuiz() {
  const [current, setCurrent] = useState(0);
  const [drafts, setDrafts] = useState<Partial<Record<ScenarioId, Partial<ScenarioAnswers>>>>({});
  const [submitted, setSubmitted] = useState<Submissions>({});
  const paper = useRef<HTMLFormElement>(null);
  const report = useRef<HTMLElement>(null);
  const { score, total, results, completed, byDimension } = scoreScenarioAnswers(submitted);
  const question = scenarios[current];
  const { id, answer } = question;
  const choices = submitted[id] ?? drafts[id] ?? {};
  const { bondYield, fxDomestic, liquidity } = choices;
  const result = results.find(item => item.id === id);
  const finished = completed === scenarios.length;
  const remaining = dimensions.filter(d => !choices[d]).length;

  function select<D extends Dimension>(dimension: D, value: ScenarioAnswers[D]) {
    setDrafts({ ...drafts, [id]: { ...choices, [dimension]: value } });
  }
  function showQuestion(index: number) {
    setCurrent(index);
    requestAnimationFrame(() => {
      const form = paper.current;
      if (form && form.getBoundingClientRect().top < 64) form.scrollIntoView();
    });
  }
  function next() {
    for (let step = 1; step <= scenarios.length; step++) {
      const index = (current + step) % scenarios.length;
      if (!submitted[scenarios[index].id]) {
        showQuestion(index);
        break;
      }
    }
  }

  return (
    <section>
      <div className="section-heading lab-heading">
        <h2>宏观情景测验</h2>
        <ResetButton label="重置测验" onClick={() => { setCurrent(0); setDrafts({}); setSubmitted({}); }} />
      </div>
      <div className="lab-grid quiz-grid">
        <div className="lab-controls">
          <div className="lab-row" aria-live="polite">
            <h3>已完成 {completed} / {scenarios.length}</h3><strong>得分 {score} / {total}</strong>
          </div>
          <progress max={scenarios.length} value={completed} aria-label="答题进度" />
          <nav aria-label="情景题目" className="quiz-nav">
            {scenarios.map(({ title, id }, index) => {
              const row = results.find(entry => entry.id === id);
              return (
                <button type="button" key={id} onClick={() => showQuestion(index)}
                  aria-current={current === index ? "step" : undefined}
                  aria-label={`第 ${index + 1} 题 ${title}${row ? "，得分 " + row.score : ""}`}>
                  <span>0{index + 1}</span><span>{title}</span>
                  {row && <small data-tone={row.score === 3 ? "positive" : "negative"}>{row.score}/3</small>}
                </button>
              );
            })}
          </nav>
        </div>
        <div className="lab-results">
          {finished && (
            <section ref={report} className="quiz-report" aria-live="polite">
              <div className="lab-row"><h3>三维能力评估</h3><strong>总分 {score} / {total}</strong></div>
              <dl>{dimensions.map(d => (
                <div key={d}>
                  <dt>{labels[d]} <strong>{byDimension[d]} / {completed}</strong></dt>
                  <dd>{byDimension[d] === completed ? "本维度全部判断正确。" : advice[d]}</dd>
                </div>
              ))}</dl>
            </section>
          )}
          <form ref={paper} className="quiz-paper" onSubmit={event => {
            event.preventDefault();
            if (!result && bondYield && fxDomestic && liquidity) {
              setSubmitted({ ...submitted, [id]: { bondYield, fxDomestic, liquidity } });
              if (completed + 1 === scenarios.length) requestAnimationFrame(() => report.current?.scrollIntoView());
            }
          }}>
            <p className="eyebrow">情景 0{current + 1} / 0{scenarios.length}　{question.market}</p>
            <h3 className="editorial">{question.title}</h3>
            <p className="quiz-prompt">{question.prompt}</p>
            {dimensions.map(d => (
              <fieldset key={d} disabled={!!result}>
                <legend>
                  {labels[d]}
                  {result && (result.correct[d]
                    ? <span data-tone="positive"><Check size={15} strokeWidth={1.65} />正确</span>
                    : <span data-tone="negative"><X size={15} strokeWidth={1.65} />应选{answer[d]}</span>)}
                </legend>
                <div className="quiz-options">
                  {options[d].map(value => (
                    <label key={value} data-correct={result ? (value === answer[d] ? true : choices[d] === value ? false : undefined) : undefined}>
                      <input type="radio" name={d} value={value} checked={choices[d] === value} onChange={() => select(d, value)} />
                      {value}
                    </label>
                  ))}
                </div>
              </fieldset>
            ))}
            <div className="lab-row quiz-actions">
              {!result ? (
                <>
                  <p className="meta">{remaining ? `还需判断 ${remaining} 项` : "已选齐 3 项"} · 每项 1 分</p>
                  <button type="submit" disabled={remaining > 0} className="button-primary">提交答案</button>
                </>
              ) : (
                <>
                  <strong role="status">本题得分 {result.score} / 3</strong>
                  {!finished && <button type="button" className="button-primary" onClick={next}>下一题 <ArrowRight size={16} strokeWidth={1.65} /></button>}
                </>
              )}
            </div>
          </form>
          {result && (
            <section className="lab-comment quiz-review">
              <h3>传导机制解析</h3>
              <ol>{question.explanation.map(text => <li key={text}>{text}</li>)}</ol>
              <Link href={question.href}>研读 · {question.reading} <ArrowRight size={15} strokeWidth={1.65} /></Link>
              <a href={question.source[1]} target="_blank" rel="noopener noreferrer">
                背景资料 · {question.source[0]} <ArrowUpRight size={14} strokeWidth={1.65} />
              </a>
            </section>
          )}
        </div>
      </div>
    </section>
  );
}
