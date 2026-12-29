/** 静态导航只描述研究范围。指标、图表与可选组合均以鉴权后的服务端响应为准。 */
export const privateTopics = [
  {
    id: "overview", group: "月度跟踪", title: "月度概览",
    description: "逐项查看最新观察月，也可以指定同一月份横向比较。",
    caveat: "前月只取上一个日历月，空白表示该月缺数据。",
  },
  {
    id: "china_macro", group: "宏观基本面", title: "中国宏观",
    description: "对照工业生产、消费、进出口与物价，观察供需变化。",
    caveat: "PMI 是扩散指数，不能把指数点变动当成同比增速。",
  },
  {
    id: "us_macro", group: "宏观基本面", title: "美国宏观",
    description: "结合就业、工资、通胀、住宅和消费评估需求。",
    caveat: "周度初请与月度就业的观察窗口不同，季调口径和终值需分辨。",
  },
  {
    id: "money_credit", group: "宏观基本面", title: "货币与信用",
    description: "观察货币增速、社融、贷款与政策利率之间的关系。",
    caveat: "M1 在 2025 年前后的定义待核实。过去 12 个月社融增量合计不能直接衡量信用脉冲。",
  },
  {
    id: "fiscal_property", group: "宏观基本面", title: "财政与地产",
    description: "对照预算收支、土地出让、房地产销售与投资。",
    caveat: "相邻月份的累计同比不能直接相减得到单月增速。土地出让收入需单列。",
  },
  {
    id: "rates_credit", group: "资产与风险", title: "利率与信用利差",
    description: "比较国债期限结构、同期限信用利差与评级差。",
    caveat: "信用比较应匹配期限。跨市场同一日期不保证收盘同步。",
  },
  {
    id: "equity_valuation", group: "资产与风险", title: "权益估值",
    description: "跟踪 A 股宽基价格、市盈率和市净率，参照美股走势。",
    caveat: "价格指数不含股息再投资，估值口径保留负值。",
  },
  {
    id: "equity_bond", group: "资产与风险", title: "股债相对价值",
    description: "结合盈利收益率、长期国债收益率与利差历史分位评估相对估值。",
    caveat: "仅对正市盈率计算盈利收益率。历史分位不能预测未来收益。",
  },
  {
    id: "commodities_risk", group: "资产与风险", title: "商品与市场风险",
    description: "比较原油现货、国内金铜期货、波动率与低评级信用风险。",
    caveat: "连续合约含展期价差。跨币种、跨单位、期现混合比较时勿直接相减。",
  },
  {
    id: "comparison", group: "研究工具", title: "多指标对比",
    description: "按相同观察期配对、显式降至月频，或保留独立时间轴。",
    caveat: "月末取当月最后一个有效观察值，季度数据只落在季末月，缺口不插补。",
  },
  {
    id: "econometrics", group: "研究工具", title: "计量分析",
    description: "使用已选私人序列检查有效样本、连续性与建模前提。",
    caveat: "发布日期只供事后参考，缺少完整历史版本。不得据此模拟当时可见的数据。",
  },
  {
    id: "business_cycle", group: "研究工具", title: "经济周期",
    description: "用增长和通胀动量划分象限，结合订单库存差、社融和期限利差回看轨迹。",
    caveat: "象限仅描述事后样本，存在修订和发布滞后，不能用于实时择时。",
  },
] as const;

export type PrivateTopicId = typeof privateTopics[number]["id"];
