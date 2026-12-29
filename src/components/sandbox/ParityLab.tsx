import { useState } from "react";
import type { EChartsOption } from "echarts";
import { EChartsClient, ink } from "@/components/charts/EChartsClient";
import { calculateCoveredInterestParity, evaluateCoveredArbitrage } from "@/lib/quant/international";
import { LabHeading, ResetButton, Stat } from "./Controls";

const initial = {
  spotBid: "7.1990", spotAsk: "7.2010", forwardBid: "7.0268", forwardAsk: "7.0288",
  domesticBid: "1.95", domesticAsk: "2.05", foreignBid: "4.45", foreignAsk: "4.55",
  months: "12", cost: "2",
};
const cases = [
  ["无套利均衡", initial],
  ["借美元套人民币", { ...initial, forwardBid: "6.9980", forwardAsk: "7.0000" }],
  ["借人民币套美元", { ...initial, forwardBid: "7.0560", forwardAsk: "7.0580" }],
] as const;
const pairs = [
  ["即期", "spotBid", "spotAsk"], ["远期", "forwardBid", "forwardAsk"],
  ["人民币 (%)", "domesticBid", "domesticAsk"], ["美元 (%)", "foreignBid", "foreignAsk"],
] as const;
const directions = {
  "no-arbitrage": "无套利", "borrow-domestic": "借人民币套美元", "borrow-foreign": "借美元套人民币",
};

function quote(value: number) {
  return value.toFixed(5);
}

function calculate(fields: typeof initial) {
  const { spotBid, spotAsk, forwardBid, forwardAsk, domesticBid, domesticAsk, foreignBid, foreignAsk, months, cost } = fields;
  if (Object.values(fields).some(s => !s.trim() || !Number.isFinite(+s))) return "请填全所有报价与期限。";
  if ([spotBid, spotAsk, forwardBid, forwardAsk].some(s => +s < 0.0001 || +s > 100)) return "汇率报价需在 0.0001 至 100 之间。";
  if ([domesticBid, domesticAsk, foreignBid, foreignAsk].some(s => +s < -10 || +s > 50)) return "存贷年利率需在 −10% 至 50% 之间。";
  if (+months < 1 || +months > 60 || !Number.isInteger(+months)) return "期限需为 1 至 60 的整数月。";
  if (+cost < 0 || +cost > 500) return "单次交易成本需在 0 至 500 bp 之间。";
  for (const [label, bid, ask] of pairs) {
    if (+fields[bid] > +fields[ask]) return `${label}的买价或存款利率不得高于卖价或借款利率。`;
  }

  const tenorYears = +months / 12;
  const { forwardRate } = calculateCoveredInterestParity({
    spotRate: (+spotBid + +spotAsk) / 2, domesticRate: (+domesticBid + +domesticAsk) / 200,
    foreignRate: (+foreignBid + +foreignAsk) / 200, tenorYears,
  });
  const arb = evaluateCoveredArbitrage({
    spotBid: +spotBid, spotAsk: +spotAsk, forwardBid: +forwardBid, forwardAsk: +forwardAsk,
    domesticBid: +domesticBid / 100, domesticAsk: +domesticAsk / 100,
    foreignBid: +foreignBid / 100, foreignAsk: +foreignAsk / 100,
    tenorYears, transactionCostRate: +cost / 10000,
  });
  const steps = {
    "borrow-domestic": [
      `以 ${domesticAsk}% 年利率借入人民币，按即期卖价 ${spotAsk} 购入美元。`,
      `将美元按 ${foreignBid}% 存入 ${months} 个月，同时按远期买价 ${forwardBid} 卖出到期美元本息。`,
      `到期收取人民币，扣除 ${cost} bp 成本后偿还人民币本息，保留差额。`,
    ],
    "borrow-foreign": [
      `以 ${foreignAsk}% 年利率借入美元，按即期买价 ${spotBid} 换成人民币。`,
      `将人民币按 ${domesticBid}% 存入 ${months} 个月，同时按远期卖价 ${forwardAsk} 买入美元。`,
      `到期将人民币本息按约定汇率换回美元，扣除 ${cost} bp 成本后偿还美元本息。`,
    ],
    "no-arbitrage": [
      `借美元、存人民币需按远期卖价买回美元。${forwardAsk} 不低于下界 ${quote(arb.noArbLower)}。`,
      `借人民币、存美元需按远期买价卖出美元。${forwardBid} 不高于上界 ${quote(arb.noArbUpper)}。`,
      "两个方向计入存贷利差、外汇点差和交易成本后均无正收益，维持原有头寸。",
    ],
  };
  return { ...arb, forwardRate, steps: steps[arb.direction] };
}

function bandOptions(lower: number, upper: number, fair: number, bid: number, ask: number): EChartsOption {
  const left = Math.min(lower, bid, fair), right = Math.max(upper, ask, fair);
  const pad = Math.max(0.0001, (right - left) * 0.18);
  return {
    grid: { left: 87, right: 16, bottom: 31, top: 12 },
    tooltip: { trigger: "item", confine: true, valueFormatter: value => String(value) },
    xAxis: {
      type: "value", min: left - pad, max: right + pad, splitNumber: 5,
      axisLabel: { formatter: (value: number) => value.toFixed(pad < 0.001 ? 5 : 4), hideOverlap: true },
    },
    yAxis: { type: "category", data: ["远期卖价", "理论远期", "远期买价"] },
    series: [{
      type: "scatter", symbolSize: 12,
      data: [
        { value: [ask, 0], name: "远期卖价 " + quote(ask), itemStyle: { color: ask < lower ? ink.green : ink.royal } },
        { value: [fair, 1], name: "理论远期 " + quote(fair), itemStyle: { color: ink.amber }, symbol: "diamond", symbolSize: 16 },
        { value: [bid, 2], name: "远期买价 " + quote(bid), itemStyle: { color: bid > upper ? ink.green : ink.royal } },
      ],
      tooltip: { formatter: "{b}" },
      markArea: { silent: true, itemStyle: { color: ink.royal, opacity: 0.08 }, data: [[{ xAxis: lower }, { xAxis: upper }]] },
      // Keep the boundary lines aligned with the unrounded band even for sub-pip spreads.
      markLine: { precision: 12, silent: true, label: { show: false }, symbol: "none", lineStyle: { color: ink.royal, opacity: 0.65 },
        data: [{ xAxis: lower }, { xAxis: upper }] },
    }],
  };
}

export function ParityLab() {
  const [fields, setFields] = useState(initial);
  const result = calculate(fields);
  function field(key: keyof typeof initial, label: string, step: number) {
    return <input type="number" inputMode="decimal" aria-label={label} value={fields[key]} step={step}
      onChange={event => setFields({ ...fields, [key]: event.target.value })} />;
  }

  return (
    <section>
      <LabHeading title="利率平价与抛补套利" reading="利率平价与套利边界" href="/knowledge/international/exchange-rate-parity-and-trilemma/" />
      <div className="lab-grid">
        <div className="lab-controls">
          <div className="lab-row"><h3>套利案例</h3><ResetButton onClick={() => setFields(initial)} /></div>
          <div className="lab-choices fx-cases" role="group" aria-label="套利案例">
            {cases.map(([name, values]) => (
              <button key={name} type="button" aria-pressed={fields === values} onClick={() => setFields(values)}>{name}</button>
            ))}
          </div>
          <div className="quote-fields">
            <span>USD/CNY</span><span>买价 / 存款</span><span>卖价 / 借款</span>
            {pairs.map(([name, bid, ask], index) => (
              <div className="contents" key={bid}>
                <strong>{name}</strong>
                {field(bid, name + (index < 2 ? "买价" : "存款利率"), index < 2 ? 0.0001 : 0.01)}
                {field(ask, name + (index < 2 ? "卖价" : "借款利率"), index < 2 ? 0.0001 : 0.01)}
              </div>
            ))}
          </div>
          <div className="quote-extras">
            <label>期限（月）{field("months", "期限（月）", 1)}</label>
            <label>交易成本（bp）{field("cost", "交易成本（bp）", 0.1)}</label>
          </div>
          <p className="lab-note">每美元折合人民币，买卖价均从报价银行视角列示。利率为单利年率，成本在到期换汇后一次扣除。</p>
        </div>
        {typeof result === "string" ? <p className="lab-error" role="alert">{result}</p> : (
          <div className="lab-results">
            <dl className="lab-stats fx-stats" aria-live="polite">
              <Stat label="理论远期 F*" value={quote(result.forwardRate)} note="按即期及利率中点" />
              <Stat label="无套利区间" value={`[${quote(result.noArbLower)}, ${quote(result.noArbUpper)}]`} note="含点差与交易成本" />
              <Stat label="套利方向" value={directions[result.direction]} note={result.direction === "no-arbitrage" ? "双向均不可获利" :
                result.direction === "borrow-domestic" ? "远期买价高于上界" : "远期卖价低于下界"} />
              <Stat label="年化净收益" value={result.annualizedProfitBps.toFixed(2)} unit="bp" tone={result.annualizedProfitBps > 0 ? "positive" : undefined} note="按借入本金计算" />
            </dl>
            <figure className="lab-chart">
              <figcaption className="lab-row"><h3>远期报价与无套利区间</h3><span>USD/CNY</span></figcaption>
              <div className="band-plot"><EChartsClient label="蓝色区间为无套利带，对照远期买卖价和理论远期"
                option={bandOptions(result.noArbLower, result.noArbUpper, result.forwardRate, +fields.forwardBid, +fields.forwardAsk)} /></div>
              <p className="lab-note">蓝色带为无套利区间，金色菱形为理论远期。绿色点标出可套利的一侧报价。</p>
            </figure>
            <section className="lab-comment">
              <h3>{result.direction === "no-arbitrage" ? "双向边界检验" : "操作步骤"}</h3>
              <ol>{result.steps.map(step => <li key={step}>{step}</li>)}</ol>
              <p className="lab-note">教学测算假定同期限资金和报价均可成交，未计授信限制、保证金与结算风险。</p>
            </section>
          </div>
        )}
      </div>
    </section>
  );
}
