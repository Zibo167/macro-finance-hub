# 手动校验与切换历史观测

在项目根目录使用 Python 3.10+ 标准库。所有操作仅影响本地文件，不启动服务。只有显式指定 `--fetch` 才访问美国财政部。首次初始化需要完整的 `macro-handoff-v2/data/` 交接目录。已初始化目录可独立执行后续导入和回退。

## 初始化与更新

```powershell
python -B scripts/macro-data/update_official.py seed
python -B scripts/macro-data/update_official.py import --xml 2023 .handoff/treasury-2023.xml --xml 2024 .handoff/treasury-2024.xml --xml 2025 .handoff/treasury-2025.xml --reviewed-cn macro-handoff-v2/data/cn_vintages.csv
python -B scripts/macro-data/update_official.py import --xml 202512 .handoff/treasury-202512.xml
python -B scripts/macro-data/update_official.py import --fetch 202512
```

- `seed` 先核验随包清单及四个 CSV 的 SHA-256，再用十进制复算每个日值、月末、月均和配对覆盖表。当前内容相同则输出 `unchanged`，不会改写索引。较新版本不能被初始化命令覆盖。
- `import` 可只给单月、单年或复核后的完整中国长表。年月参数为 `YYYY` 或 `YYYYMM`。多份文件同批校验，禁止年、月重叠。若目录为空，先核验交接包并在内存中叠加本批变化，整批通过才激活。
- 本地 XML 只能使用从 [财政部名义平价收益率入口](https://home.treasury.gov/treasury-daily-interest-rate-xml-feed) 按指定时段取得且人工核对出处的原件。离线解析本身无法证明文件的下载来源。网络模式构造固定 HTTPS 地址，拒绝重定向、非 XML、分页、文档类型声明、超出 12 MB 及超时响应。传输等待上限为 15 秒，失败后人工重试。
- `--reviewed-cn` 仅供逐条核对原文和日期证据后使用，保持交接长表字段。现有事实不得更改或删除。未来修订另起版本，保留可见日期、证据链接和复核日。新增来源域名须先完成审核再加入 `sources.py` 的 `CN_HOSTS`。脚本不推测披露时刻。
- 日值缺任一腿不参与月均或月末，同日双列有效才配对。0 是有效值。缺整月、丢失既有日期、全月无配对或已结束月份有效配对少于 15 天，均中止切换。15 天是试点异常筛查阈值，完整交易日历仍待独立核对。未完月份见 `quality.json` 的 `us.partialMonth` 和 `us.asOf`。不填补周末及节假日。来源按 `us.sources[].periods` 关联，月度修订可以与年度来源共存。
- 原件仅以内容摘要归档于 `.handoff/official-inputs/`。公开静态目录存放提取数值、出处和复核报告。发布授权尚待核实。本地验证后仍需单独确认是否允许公开展示及下载。

## 状态与恢复

`public/official/index.json` 的 `current` 指向 `snapshots/<id>/`，其中包含四个 CSV、`manifest.json`、`quality.json`。每次写入在临时目录内复核摘要，候选目录完整后以原子替换切换索引。相同输入或仅 feed 更新时间不同不会重复发版。历史版本保留。索引摘要覆盖清单和质量报告，`contentHash` 对按文件名排序、无多余空白的 `file_sha256` JSON 对象取 SHA-256。换行符也参与哈希校验。

`status.json` 的 `state` 为 `ready`、`stale` 或 `unavailable`。失败时命令以非零状态退出，终端显示具体原因。已有索引继续提供上一版，首次失败则保留空状态。修正后重跑导入，或选定已核验历史版本回退。不会把本地路径和底层异常公开。

```powershell
python -B scripts/macro-data/update_official.py rollback
python -B scripts/macro-data/update_official.py rollback --target hub-v2-20261229
npm run test -- src/lib/official/__tests__/updateOfficial.test.ts
```

不指定目标时切到 `previous`。必须有可用的不同版本，且重新通过摘要与质量检查。可在子命令前加 `--root .handoff/test-official --archive .handoff/test-inputs` 隔离演练。测试使用系统临时目录，修改的示例数据不会进入静态目录。
