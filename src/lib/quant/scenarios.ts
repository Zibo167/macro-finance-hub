import type { Discipline } from "@/types/content";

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
  discipline: Discipline;
  background: string;
  event: string;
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
    discipline: "monetary",
    background: "市场原本预期按兵不动。",
    event: "决议还上调了未来两年的政策利率路径，其他央行维持原有指引。假设期限溢价稳定，未来一周美国市场如何重定价？",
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
    discipline: "monetary",
    background: "国内融资需求偏弱，银行把部分释放的资金投向国债。",
    event: "央行不回笼这笔资金，海外利率维持高位，外汇市场由相对收益主导。判断未来一个月的方向。",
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
    discipline: "international",
    background: "企业集中购汇，结汇推迟。",
    event: "离岸人民币拆借成本跳升，境内央行却足额对冲外汇流出并额外投放资金。假设一周内购汇需求仍占主导，债市只考察在岸国债。",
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
    discipline: "monetary",
    background: "本周通胀数据推高了近期加息预期，衰退担忧又引发长债避险买盘。",
    event: "海外短率同步调整，美元利差优势没有扩大。银行依赖短期融资并开始提高贷款门槛。",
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
    discipline: "international",
    background: "以退出收益率曲线控制为背景，假设正常化速度超出预期，海外利率不变。",
    event: "央行继续常规购债以维持市场运转，日元套利头寸则快速平仓。考察最初数日。",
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
    discipline: "international",
    background: "政府增发国债用于基建。资本流动性较高但有限，扩张引起的资本流入超过进口付汇增量。",
    event: "央行买入外汇守住窄幅波动带，不做冲销。判断新均衡相对基线的变化。",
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
    discipline: "international",
    background: "当地银行依赖短期美元掉期滚动融资。",
    event: "美元互换额度尚未到位，境外基金卖出当地本币国债换回美元。假设本周央行没有对冲资金外流。",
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
    discipline: "monetary",
    background: "供给中断推高油价。央行优先稳定近期通胀预期，长期预期仍锚定，远期增长预期大幅下修。",
    event: "假设本季进口付汇压力强于利差效应，央行同时限制信贷扩张。",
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
  {
    id: "qt-reserve-scarcity",
    title: "美联储持续 QT，隔夜逆回购缓冲耗尽",
    market: "美国 · 美元",
    discipline: "monetary",
    background: "美联储隔夜逆回购（ON RRP）余额已降至零，银行准备金刚好满足日常结算。财政部存款、流通现金及其他负债保持不变。",
    event: "未来一个月再有 500 亿美元美债到期不续作，央行不额外投放。交易商靠回购承接新债，银行提高授信门槛。考察短期美债和美元，海外短率不变，汇市由融资需求主导。",
    answer: { bondYield: "上行", fxDomestic: "升值", liquidity: "收紧" },
    explanation: [
      "按央行资产负债表恒等式，准备金减少 500 亿美元。交易商争夺隔夜资金，要求更高收益才愿持有短债。",
      "美元融资溢价上升，急需美元交割的跨境借款人转向即期购汇，美元相对其他货币升值。",
      "银行保留结算头寸，减少同业融出和企业授信。准备金进入稀缺区间后，同额缩表对信用供给的影响更强。",
    ],
    reading: "量化紧缩与准备金充裕框架",
    href: "/knowledge/monetary/quantitative-easing-and-balance-sheet/",
    source: ["美联储 · 缩表与准备金需求", "https://www.federalreserve.gov/econres/feds/files/2026019pap.pdf"],
  },
  {
    id: "yen-carry-unwind",
    title: "日本央行加息并削减购债，全球日元套息平仓",
    market: "日本 · 日元",
    discipline: "international",
    background: "基金借入短期日元买入高息外币资产，未对冲汇率风险。海外利率持平，基金杠杆已接近风控上限。",
    event: "日本央行意外加息 50 bp 并大幅减少国债购买。未来一周，政策重定价强于避险买盘，银行同步削减日元融资额度。判断日本国债、日元和日元融资条件。",
    answer: { bondYield: "上行", fxDomestic: "升值", liquidity: "收紧" },
    explanation: [
      "加息抬高预期短率，减购又让私人部门承担更多久期风险，日本国债收益率上行。",
      "利差收入下降，基金卖出高息货币、买回日元还款。日元升值扩大剩余空头的汇兑损失，引发第二轮平仓。",
      "波动率上升触发追加保证金，银行同时收缩额度。融资需求集中在最缺现金的时点，日元信用条件收紧。",
    ],
    reading: "外汇套息交易与崩盘风险",
    href: "/knowledge/international/carry-trade-and-fx-factor-investing/",
    source: ["国际清算银行 · 套息平仓与市场震荡", "https://www.bis.org/publications/bulletin-90-market-turbulence-and-carry-trade-unwind-august-2024"],
  },
  {
    id: "unfunded-tax-cuts",
    title: "无配套财源的减税推高长端期限溢价",
    market: "英国 · 英镑",
    discipline: "monetary",
    background: "政府宣布大规模永久减税，未提出削减支出或新增税源的方案。财政赤字扩大，新增融资集中在长期国债。",
    event: "假定未来一周预期短率路径不变，海外资金因财政风险撤出，规模超过追逐高利差的流入。养老金需补缴保证金，央行暂未干预。考察 30 年期英债。",
    answer: { bondYield: "上行", fxDomestic: "贬值", liquidity: "收紧" },
    explanation: [
      "市场需吸收更多长债，投资者要求更高的期限溢价。即使预期短率不动，30 年期收益率仍会上行。",
      "收益率增量补偿持债风险。外资卖债后将英镑换回外币，净流出主导汇市，英镑贬值。",
      "长债跌价使杠杆头寸面临追保。基金变卖资产筹现，交易商缩减融资，进一步加剧抛压。",
    ],
    reading: "财政与货币政策协调及债务动态",
    href: "/knowledge/monetary/fiscal-monetary-interaction-and-ftpl/",
    source: ["英格兰银行 · 英债市场流动性案例", "https://www.bankofengland.co.uk/quarterly-bulletin/2023/2023/financial-stability-buy-sell-tools-a-gilt-market-case-study"],
  },
  {
    id: "targeted-relending",
    title: "结构性再贷款叠加降准与 LPR 下调",
    market: "中国 · 人民币",
    discipline: "monetary",
    background: "科技企业有合格项目等待融资，银行资本充足。海外政策利率和国内通胀预期保持稳定，人民币汇率受短期利差主导。",
    event: "人民银行新增低成本结构性再贷款并降准 50 bp，报价行同步下调 1 年期 LPR。银行扩大合格贷款投放，并用剩余资金增持短债。判断未来一个月的短期国债和整体信用条件。",
    answer: { bondYield: "下行", fxDomestic: "贬值", liquidity: "宽松" },
    explanation: [
      "降准减少法定准备金占用，再贷款降低合格信贷的资金成本。银行增持短债，债价上涨、收益率下行。",
      "国内短率回落而海外短率未变，人民币资产的相对收益下降，题设条件下人民币承受贬值压力。",
      "银行能以较低成本为合格项目融资，LPR 下调也降低新贷款定价。借款需求得到满足，信用扩张带动存款增加。",
    ],
    reading: "中央银行与货币政策工具",
    href: "/knowledge/monetary/central-bank-and-monetary-policy/",
    source: ["国新办 · 降准与结构性货币政策工具", "https://www.csrc.gov.cn/csrc/c106311/c7555758/content.shtml"],
  },
  {
    id: "sovereign-bank-loop",
    title: "欧元区边缘国陷入主权与银行的厄运循环",
    market: "欧元区边缘国 · 欧元",
    discipline: "international",
    background: "本国银行重仓按市价计量的本国国债，政府为银行债务提供担保。德国国债收益率和欧洲央行政策路径保持不变。",
    event: "赤字超出预期，投资者将该国债券换成德国国债，资金留在欧元区。假定一周内没有其他外汇冲击，银行面临抵押品折扣上调。判断该国国债、欧元兑美元和该国信用条件。",
    answer: { bondYield: "上行", fxDomestic: "震荡", liquidity: "收紧" },
    explanation: [
      "偿债风险上升带来抛售。德国国债收益率不变，该国国债收益率上行，两国利差走阔。",
      "两种国债都用欧元结算，区内换仓无须净卖出欧元。缺少新的跨币种资金流时，欧元以震荡为基准。",
      "持债损失侵蚀银行资本，抵押融资能力下降，银行压缩信贷。政府救助的潜在成本又反过来抬高主权风险。",
    ],
    reading: "主权债务定价与主权银行风险传导",
    href: "/knowledge/international/sovereign-debt-and-default-risk/",
    source: ["欧洲央行 · 厄运循环与违约激励", "https://www.ecb.europa.eu/press/research-publications/resbull/2024/html/ecb.rb241216~56e9933c88.en.html"],
  },
  {
    id: "sudden-stop",
    title: "外债货币错配遭遇资本突然中断",
    market: "新兴市场 · 本币",
    discipline: "international",
    background: "企业收入全为本币，半年内需偿还 100 亿美元外债，仅持有 20 亿美元现金，没有外汇套保。汇率浮动，银行贷款以企业净值为担保基础。",
    event: "境外债权人停止续贷（Sudden Stop），企业立即购汇补足缺口。外资同步卖出当地本币国债，央行不提供额外外汇或流动性。判断最初数周的变化。",
    answer: { bondYield: "上行", fxDomestic: "贬值", liquidity: "收紧" },
    explanation: [
      "外资撤出压低本币国债价格，留在市场的买家要求更高的风险补偿，收益率上行。",
      "企业有 80 亿美元净缺口，偿债购汇与证券资金外流叠加，本币贬值。",
      "每美元多付一单位本币，净债务负担就增加 80 亿单位本币。企业净值缩水触发授信收缩，进一步放大再融资困难。",
    ],
    reading: "货币危机三代模型与资本突然中断",
    href: "/knowledge/international/currency-crises-and-sudden-stops/",
    source: ["国际清算银行 · 新兴市场的货币错配与外部冲击", "https://www.bis.org/publications/qr-202603/monetary-responses-external-shocks-emerging-market-economies-role-financial-vulnerabilities"],
  },
  {
    id: "stablecoin-run",
    title: "美元稳定币挤兑引发短债抛售与回购压力",
    market: "美国 · 美元",
    discipline: "monetary",
    background: "大型法币抵押稳定币一天内收到 120 亿美元赎回指令。发行人有 30 亿美元现金，其余储备为短期美国国债，当天没有到期回款。",
    event: "发行人只能卖券兑付，交易商靠回购融资接盘。赎回款留在美元银行存款，银行维持普通贷款供给。判断当日短期美债、美元对其他法币的汇率和不同市场的流动性。",
    answer: { bondYield: "上行", fxDomestic: "震荡", liquidity: "结构分化" },
    explanation: [
      "发行人需从卖券中筹集 90 亿美元。短债卖盘超过原有买盘，成交价格下跌，收益率上行。",
      "赎回者把美元计价代币换成美元存款，未发生跨币种抛售。代币可能脱锚，美元对其他法币仍可震荡。",
      "交易商为新增库存借入现金，回购利率上升。银行存款体系承接赎回款、普通授信维持，融资压力集中在证券市场。",
    ],
    reading: "稳定币储备资产与挤兑风险",
    href: "/knowledge/monetary/cbdc-stablecoins-and-monetary-sovereignty/",
    source: ["国际清算银行 · 稳定币流量与短债定价", "https://www.bis.org/publications/working-paper-1270-stablecoins-and-safe-asset-prices"],
  },
  {
    id: "partial-sterilization",
    title: "央行抛售外储，未完全对冲本币回笼",
    market: "管理浮动经济体 · 本币",
    discipline: "international",
    background: "本币连续贬值，银行超额准备金偏低。以干预前一刻为比较基准，假设干预当日央行售汇量超过私人部门的净购汇量。",
    event: "央行卖出外汇储备并收回 1,000 亿元本币，随后通过逆回购只投放 600 亿元。银行卖出短债补足结算头寸并压缩授信。判断当日短端收益率与本币市场变化。",
    answer: { bondYield: "上行", fxDomestic: "升值", liquidity: "收紧" },
    explanation: [
      "净回笼 400 亿元本币，银行出售短债换取结算资金，短债价格下跌、收益率上行。",
      "央行向市场提供外汇并买入本币。当日售汇超过私人净购汇需求，本币相对干预前反弹升值。",
      "逆回购只抵消了六成回笼。卖债能在银行之间调剂准备金，无法补回全体系的缺口，信用供给因此收紧。",
    ],
    reading: "国际货币体系、外汇储备与跨境结算",
    href: "/knowledge/international/international-monetary-system-and-rmb/",
    source: ["澳大利亚储备银行 · 外汇干预与冲销", "https://www.rba.gov.au/publications/bulletin/2011/dec/7.html"],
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
