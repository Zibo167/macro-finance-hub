export const dimensions = ["bondYield", "fxDomestic", "liquidity"] as const;
export type Dimension = (typeof dimensions)[number];

export const options = {
  bondYield: ["上行", "下行", "双向分化"],
  fxDomestic: ["升值", "贬值", "震荡"],
  liquidity: ["收紧", "宽松", "结构分化"],
} as const;

export type ScenarioAnswers = {
  [D in Dimension]: (typeof options)[D][number];
};

interface Scenario {
  id: string;
  title: string;
  market: string;
  prompt: string;
  answer: ScenarioAnswers;
  explanation: readonly [string, string, string];
  reading: string;
  href: string;
  source: readonly [string, string];
}

// Each exercise specifies a market, a horizon and which shocks dominate.
// The historical background does not imply an unconditional market forecast.
export const scenarios = [
  {
    id: "fed-surprise",
    title: "美联储意外鹰派加息 50 bp",
    market: "美国 · 美元",
    prompt: "市场原本预期按兵不动。决议还上调了未来两年的政策利率路径，其他央行维持原有指引。假设期限溢价稳定，未来一周美国市场如何重定价？",
    answer: { bondYield: "上行", fxDomestic: "升值", liquidity: "收紧" },
    explanation: [
      "预期短率路径上移，未来现金流按更高利率折现，美债价格下跌，收益率上行。",
      "预期利差向美国倾斜。在风险偏好不变的条件下，投资者增持美元资产，带动美元升值。",
      "批发融资和新增贷款利率随之上调，杠杆需求减弱，美元信用条件收紧。",
    ],
    reading: "中央银行与货币政策工具",
    href: "/knowledge/monetary/central-bank-and-monetary-policy/",
    source: ["美联储 · 货币紧缩的国际溢出", "https://www.federalreserve.gov/econres/notes/feds-notes/international-spillovers-of-tighter-monetary-policy-20221222.html"],
  },
  {
    id: "reserve-cut",
    title: "央行全面降准 50 bp",
    market: "中国 · 人民币",
    prompt: "国内融资需求偏弱，银行把部分释放的资金投向国债。央行不回笼这笔资金，海外利率维持高位，外汇市场由相对收益主导。判断未来一个月的方向。",
    answer: { bondYield: "下行", fxDomestic: "贬值", liquidity: "宽松" },
    explanation: [
      "同一笔存款需要缴存的准备金减少。银行可用资金增加，配置国债推动债价上涨、收益率下行。",
      "人民币资产的相对利息收入下降，边际资金偏向外币资产，人民币承受贬值压力。",
      "准备金约束放松使银行更容易扩表，广义流动性趋松。贷款实际增幅仍取决于借款需求和银行资本。",
    ],
    reading: "货币供给与信用创造机制",
    href: "/knowledge/monetary/money-supply-and-credit-creation/",
    source: ["中国政府网 · 降准与长期流动性", "https://app.www.gov.cn/govdata/gov/202409/27/519960/article.html"],
  },
  {
    id: "renminbi-pressure",
    title: "人民币阶段性贬值压力",
    market: "中国 · 人民币",
    prompt: "企业集中购汇，结汇推迟。离岸人民币拆借成本跳升，境内央行却足额对冲外汇流出并额外投放资金。假设一周内购汇需求仍占主导，债市只考察在岸国债。",
    answer: { bondYield: "下行", fxDomestic: "贬值", liquidity: "结构分化" },
    explanation: [
      "在岸净投放压低回购融资成本，增加银行持债需求，境内国债收益率趋于下行。",
      "购汇盘大于结汇盘，美元相对稀缺，单位美元所需人民币增加，对应人民币贬值。",
      "离岸人民币头寸紧张与在岸资金充裕并存，跨境调拨受限使两个资金池出现分化。",
    ],
    reading: "外汇市场与汇率风险对冲",
    href: "/knowledge/international/fx-market-and-risk-hedging/",
    source: ["国际清算银行 · 在岸与离岸市场", "https://www.bis.org/publications/beyond-swings-risk-appetite"],
  },
  {
    id: "inversion",
    title: "美债 10Y−2Y 深度倒挂",
    market: "美国 · 美元",
    prompt: "本周通胀数据推高了近期加息预期，衰退担忧又引发长债避险买盘。海外短率同步调整，美元利差优势没有扩大。银行依赖短期融资并开始提高贷款门槛。",
    answer: { bondYield: "双向分化", fxDomestic: "震荡", liquidity: "收紧" },
    explanation: [
      "两年期收益率跟随近期政策预期上行，十年期则受未来降息预期和避险买盘压低，负利差扩大。",
      "利差未形成新的单边驱动。避险需求与美国增长走弱的影响相抵，美元以区间震荡为基准判断。",
      "短期负债成本上升，新增长贷回报相对受压。银行收紧授信，信用供给放缓。",
    ],
    reading: "利率决定理论与国债收益率曲线",
    href: "/knowledge/monetary/interest-rates-and-yield-curve/",
    source: ["旧金山联储 · 曲线倒挂与衰退风险", "https://www.frbsf.org/research-and-insights/publications/economic-letter/2022/05/current-recession-risk-according-to-yield-curve/"],
  },
  {
    id: "boj-exit",
    title: "日本央行退出 YCC 与负利率",
    market: "日本 · 日元",
    prompt: "以退出收益率曲线控制为背景，假设正常化速度超出预期，海外利率不变。央行继续常规购债以维持市场运转，日元套利头寸则快速平仓。考察最初数日。",
    answer: { bondYield: "上行", fxDomestic: "升值", liquidity: "结构分化" },
    explanation: [
      "负利率退出抬升短端锚，长端失去原有目标约束，超预期的正常化推动日债收益率上行。",
      "借入日元的利差交易吸引力下降，平仓需要买回日元还债，带来日元升值压力。",
      "杠杆交易可获得的低成本融资减少，常规购债仍支持现券市场，两个渠道的流动性变化不同。",
    ],
    reading: "中央银行与货币政策工具",
    href: "/knowledge/monetary/central-bank-and-monetary-policy/",
    source: ["日本银行 · 2024 年货币政策框架调整", "https://www.boj.or.jp/en/mopo/mpmdeci/state_2024/k240319a.htm"],
  },
  {
    id: "peg-stimulus",
    title: "固定汇率制下的扩张性财政刺激",
    market: "小型开放经济 · 本币",
    prompt: "政府增发国债用于基建。资本流动性较高但有限，扩张引起的资本流入超过进口付汇增量。央行买入外汇守住窄幅波动带，不做冲销。判断新均衡相对基线的变化。",
    answer: { bondYield: "上行", fxDomestic: "震荡", liquidity: "宽松" },
    explanation: [
      "财政扩张推高产出和资金需求。有限资本流动下，需要正利差吸引资金弥补进口增加，均衡利率小幅上行。",
      "资本流入带来升值压力，央行买入外汇抵消压力，本币留在锚点附近。三项选择中以震荡表示窄幅波动。",
      "央行购汇支付本币且不冲销，基础货币增加，货币供给内生扩张，缓和最初的利率上升。",
    ],
    reading: "蒙代尔-弗莱明模型与不可能三角",
    href: "/knowledge/international/mundell-fleming-and-trilemma/",
    source: ["国际货币基金组织 · 汇率制度与政策传导", "https://www.elibrary.imf.org/downloadpdf/display/book/9781589060944/ch10.pdf#page=19"],
  },
  {
    id: "dollar-shortage",
    title: "全球避险情绪飙升，离岸美元荒",
    market: "新兴市场 · 本币",
    prompt: "当地银行依赖短期美元掉期滚动融资。美元互换额度尚未到位，境外基金卖出当地本币国债换回美元。假设本周央行没有对冲资金外流。",
    answer: { bondYield: "上行", fxDomestic: "贬值", liquidity: "收紧" },
    explanation: [
      "境外投资者为筹集美元抛售当地国债，风险溢价扩大，本币债券价格下降，收益率上行。",
      "美元债务到期与集中换汇叠加，现货美元需求增加，浮动汇率下本币贬值。",
      "掉期续作成本上升，本币贬值又增加未对冲的偿债负担。银行压缩信用额度，流动性进一步收紧。",
    ],
    reading: "全球流动性与美元周期",
    href: "/knowledge/international/global-liquidity-and-usd-cycle/",
    source: ["国际清算银行 · 外汇掉期中的美元债务", "https://www.bis.org/publications/qr-202212/dollar-debt-fx-swaps-and-forwards-huge-missing-and-growing"],
  },
  {
    id: "oil-stagflation",
    title: "国际油价供给冲击推升滞胀风险",
    market: "原油净进口国 · 本币",
    prompt: "供给中断推高油价。央行优先稳定近期通胀预期，长期预期仍锚定，远期增长预期大幅下修。假设本季进口付汇压力强于利差效应，央行同时限制信贷扩张。",
    answer: { bondYield: "双向分化", fxDomestic: "贬值", liquidity: "收紧" },
    explanation: [
      "短端计入抗通胀加息，长端受需求下滑及未来降息预期压低，短升长降。",
      "能源进口账单扩大，贸易条件恶化。外汇需求的影响超过加息带来的资本流入，本币贬值。",
      "融资成本上升，银行又限制新增授信。企业需要更多营运资金却更难融资，流动性趋紧。",
    ],
    reading: "通货膨胀与金融危机传导",
    href: "/knowledge/monetary/inflation-and-financial-crisis/",
    source: ["国际货币基金组织 · 大宗商品价格冲击", "https://www.imf.org/en/-/media/files/publications/esr/2024/english/ch2.pdf#page=11"],
  },
] as const satisfies readonly Scenario[];

export type ScenarioId = (typeof scenarios)[number]["id"];
export type Submissions = Partial<Record<ScenarioId, ScenarioAnswers>>;

export function scoreScenarioAnswers(submissions: Readonly<Submissions>) {
  const byDimension = { bondYield: 0, fxDomestic: 0, liquidity: 0 };
  const results = scenarios.flatMap(({ id, answer }) => {
    const response = submissions[id];
    if (!response) return [];
    const correct = {
      bondYield: answer.bondYield === response.bondYield,
      fxDomestic: answer.fxDomestic === response.fxDomestic,
      liquidity: answer.liquidity === response.liquidity,
    };
    const score = dimensions.filter(d => correct[d]).length;
    for (const d of dimensions) if (correct[d]) byDimension[d]++;
    return [{ id, correct, score }];
  });
  return {
    results, byDimension, completed: results.length,
    score: results.reduce((sum, row) => sum + row.score, 0),
    total: scenarios.length * dimensions.length,
  };
}
