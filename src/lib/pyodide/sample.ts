// Run inside both the Worker and the exported script. Validate dates independently
// of the browser so edited inputs cannot silently turn a gap into a single period.
export const samplePython = String.raw`
import re
from datetime import date
from itertools import groupby

def period_key(label):
    if not isinstance(label, str):
        raise StatisticalBlock("日期必须为年、季、月或日的文本标签。")
    match = re.fullmatch(r"(\d{4})(?:[-/]?(?:Q([1-4])|(\d{1,2})(?:[-/](\d{1,2}))?))?",
                         label, re.ASCII | re.IGNORECASE)
    if not match:
        raise StatisticalBlock(f"无效日期「{label}」。")
    year, quarter, month, day = (int(part) if part else None for part in match.groups())
    try:
        stamp = date(year, month if month is not None else 1, day if day is not None else 1)
    except ValueError as exc:
        raise StatisticalBlock(f"无效日期「{label}」。") from exc
    if day:
        return "daily", stamp.toordinal()
    if month:
        return "monthly", 12 * year + month - 1
    if quarter:
        return "quarterly", 4 * year + quarter - 1
    return "annual", year

def period_label(freq, key):
    if freq == "daily":
        return date.fromordinal(key).isoformat()
    if freq == "monthly":
        return f"{key // 12:04d}-{key % 12 + 1:02d}"
    if freq == "quarterly":
        return f"{key // 4:04d}-Q{key % 4 + 1}"
    return f"{key:04d}"

def span(rows):
    return dict(start=rows[0][1], end=rows[-1][1], count=len(rows))

def snapshot(rows, freq):
    gaps = []
    count = 0
    for left, right in zip(rows, rows[1:]):
        count += right[0] - left[0] - 1
        # 限制日期列表的大小，保留完整缺口数。
        stop = min(right[0], left[0] + 1 + 1000 - len(gaps))
        gaps.extend(period_label(freq, key) for key in range(left[0] + 1, stop))
    return dict(**span(rows), gaps=gaps, gapCount=count)

def prepare_sample(options):
    columns, dates, values = (options[k] for k in ("columns", "dates", "values"))
    strategy = options.get("gapStrategy", "continuous")
    if strategy not in ("continuous", "longest-contiguous", "segmented-diff"):
        raise StatisticalBlock("未知的时间缺口处理策略。")
    if not columns or len(set(columns)) != len(columns):
        raise StatisticalBlock("所选变量不能为空或重复。")
    if not dates or len(dates) != len(values) or not all(len(row) == len(columns) for row in values):
        raise StatisticalBlock("请检查日期、观测行和所选变量的数量。")

    # 保留原始日期标签，用日历期号排序、查重和切分。
    freq = period_key(dates[0])[0]
    rows = []
    for label, row in zip(dates, values):
        kind, key = period_key(label)
        if kind != freq:
            raise StatisticalBlock("日期频率不一致，请使用同一频率。")
        if not all(v is None or type(v) in (float, int) for v in row):
            raise StatisticalBlock(f"{label} 含非数值观测，请检查数据。")
        rows.append((key, label, [v if v is not None and math.isfinite(v) else None for v in row]))
    rows.sort(key=lambda r: r[0])
    conflicts = []
    for key, group in groupby(rows, key=lambda r: r[0]):
        matches = [dict(zip(columns, r[2])) for r in group]
        if len(matches) > 1:
            conflicts.append(period_label(freq, key) + " " + json.dumps(matches, ensure_ascii=False))
    if conflicts:
        raise StatisticalBlock("重复日期，需先核对冲突数值并处理重复记录。" + "；".join(conflicts))

    before = snapshot(rows, freq)
    missing = {c: [label for _, label, row in rows if row[i] is None] for i, c in enumerate(columns)}
    complete = [r for r in rows if None not in r[2]]
    if not complete:
        raise StatisticalBlock("所选变量没有完整观测。")
    after = snapshot(complete, freq)
    blocks = []
    for row in complete:
        if not blocks or row[0] != blocks[-1][-1][0] + 1:
            blocks.append([])
        blocks[-1].append(row)
    loss = len(rows) - len(complete)
    audit = dict(frequency=freq, before=before, after=after, duplicates=[],
                 wasUnsorted=options.get("sourceWasUnsorted", False) or dates != [r[1] for r in rows],
                 missingByColumn=missing, alignmentLoss=loss,
                 alignmentLossByColumn={c: loss - len(missing[c]) for c in columns},
                 trimmedStart=rows.index(complete[0]), trimmedEnd=len(rows) - rows.index(complete[-1]) - 1,
                 segments=[span(block) for block in blocks])
    if strategy == "continuous" and len(blocks) > 1:
        raise StatisticalBlock(f"时间缺口始于 {after['gaps'][0]}，共 {after['gapCount']} 期。"
                               "请选择最长连续区间或分段差分，不自动插值。", code="time_gap")
    if strategy == "longest-contiguous":
        blocks = [max(blocks, key=len)]

    # 差分只发生在各自的连续段内。分段输出不生成可供时序模型误用的合并样本。
    differences = []
    for block in blocks:
        changes = []
        for prev, curr in zip(block, block[1:]):
            delta = {c: curr[2][i] - prev[2][i] for i, c in enumerate(columns)}
            if not all(math.isfinite(v) for v in delta.values()):
                raise StatisticalBlock("差分超出有限数值范围。")
            changes.append(dict(date=curr[1], values=delta))
        differences.append(changes)
    selection = dict(audit=audit, strategy=strategy, intervals=[span(b) for b in blocks],
                     differenceSegments=differences)
    if strategy == "segmented-diff":
        return None, selection
    frame = pd.DataFrame([r[2] for r in blocks[0]], columns=columns,
                         index=[r[1] for r in blocks[0]], dtype=float)
    return frame, selection

def validate_sample(frame, minimum, multivariate=False):
    n = len(frame.columns)
    if not (2 <= n <= 4 if multivariate else n == 1):
        raise StatisticalBlock("请按模型要求选择变量。")
    if len(frame) < minimum:
        raise StatisticalBlock(f"当前连续样本仅有 {len(frame)} 期，至少需要 {minimum} 期完整观测。",
                               code="insufficient_sample")
    if frame.nunique().min() < 2:
        raise StatisticalBlock("所选变量含常数序列，请更换变量或扩大样本。")
`;
