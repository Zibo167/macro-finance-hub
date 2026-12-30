// Run inside both the Worker and the exported script. Validate dates independently
// of the browser so edited inputs cannot silently turn a gap into a single period.
export const samplePython = String.raw`
import re
from collections import Counter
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

def snapshot(rows, between_fn):
    gaps = []
    count = 0
    for left, right in zip(rows, rows[1:]):
        step_count, step_labels = between_fn(left, right)
        count += step_count
        if len(gaps) < 1000:
            gaps.extend(step_labels[:1000 - len(gaps)])
    return dict(**span(rows), gaps=gaps, gapCount=count)

def prepare_sample(options):
    columns, dates, values = (options[k] for k in ("columns", "dates", "values"))
    strategy = options.get("gapStrategy", "continuous")
    calendar = options.get("calendar") or {}
    if strategy not in ("continuous", "longest-contiguous", "segmented-diff"):
        raise StatisticalBlock("未知的时间缺口处理策略。")
    if not columns or len(set(columns)) != len(columns):
        raise StatisticalBlock("所选变量不能为空或重复。")
    if not dates or len(dates) != len(values) or not all(len(row) == len(columns) for row in values):
        raise StatisticalBlock("请检查日期、观测行和所选变量的数量。")

    label_freq = period_key(dates[0])[0]
    raw_rows = []
    for label, row in zip(dates, values):
        kind, key = period_key(label)
        if kind != label_freq:
            raise StatisticalBlock("日期频率不一致，请使用同一频率。")
        if not all(v is None or type(v) in (float, int) for v in row):
            raise StatisticalBlock(f"{label} 含非数值观测，请检查数据。")
        raw_rows.append((key, label, [v if v is not None and math.isfinite(v) else None for v in row]))

    col_freqs = calendar.get("columnFrequencies") or {}
    selected_native = sorted({col_freqs[c] for c in columns if c in col_freqs})
    all_quarterly = selected_native == ["Q"]
    mixed_q_other = label_freq == "monthly" and "Q" in selected_native and any(f != "Q" for f in selected_native)
    if mixed_q_other and calendar.get("frequency") != "quarterly":
        raise StatisticalBlock(
            "所选变量混合了季频与月频序列，非季末月属于结构性空月而非数据缺失；"
            "请切换为单变量分析、改选同频变量，或显式按季末聚合后再建模。",
            code="time_gap",
        )

    was_unsorted = options.get("sourceWasUnsorted", False) or any(
        raw_rows[i][0] < raw_rows[i - 1][0] for i in range(1, len(raw_rows))
    )
    raw_rows.sort(key=lambda r: r[0])

    structural_empty_months = None
    # Recover native quarterly timeline when monthly table holds quarterly-only selection or explicit quarterly aggregation.
    if label_freq == "monthly" and (all_quarterly or calendar.get("frequency") == "quarterly"):
        q_rows = []
        non_q_has_val = False
        for key, label, vals in raw_rows:
            if key % 3 == 2:
                q_ord = key // 3
                q_label = period_label("quarterly", q_ord)
                q_rows.append((q_ord, q_label, vals))
            elif any(col_freqs.get(c) == "Q" and v is not None for c, v in zip(columns, vals)):
                non_q_has_val = True
        if non_q_has_val:
            raise StatisticalBlock("季频指标在非季末月存在观测，请先核对观察期。")
        if not q_rows:
            raise StatisticalBlock("当前区间没有季末月，无法生成季度样本。")
        structural_empty_months = len(raw_rows) - len(q_rows)
        raw_rows = q_rows
        label_freq = "quarterly"

    eff_freq = label_freq
    if label_freq == "daily":
        hint = calendar.get("frequency")
        if hint in ("weekly", "market_day", "daily"):
            eff_freq = hint
        elif selected_native == ["W"]:
            eff_freq = "weekly"
        elif selected_native == ["D"]:
            eff_freq = "market_day"

    calendar_status = None
    observation_order_used = False
    date_offset_count = None

    if eff_freq == "weekly":
        if selected_native == ["W"] and "D" in col_freqs.values():
            raw_rows = [r for r in raw_rows if any(v is not None for v in r[2])]
            if not raw_rows:
                raise StatisticalBlock("所选变量没有完整观测。")
        dow_counts = Counter(date.fromordinal(r[0]).weekday() for r in raw_rows)
        anchor_dow = max(dow_counts.items(), key=lambda item: item[1])[0]
        first_dow = date.fromordinal(raw_rows[0][0]).weekday()
        delta = anchor_dow - first_dow
        if delta > 3:
            delta -= 7
        if delta < -3:
            delta += 7
        anchor_ord = raw_rows[0][0] + delta
        rows = []
        offsets = 0
        for key, label, vals in raw_rows:
            week_slot = int(round((key - anchor_ord) / 7.0))
            canon_ord = anchor_ord + week_slot * 7
            if key != canon_ord:
                offsets += 1
            canonical = date.fromordinal(canon_ord).isoformat() if 1 <= canon_ord <= date.max.toordinal() else label
            rows.append((key, label, vals, week_slot, canonical))
        date_offset_count = offsets
        calendar_status = "verified"
        def between_fn(a, b):
            cnt = max(0, b[3] - a[3] - 1)
            stop = min(b[3], a[3] + 1 + 1000)
            return cnt, [date.fromordinal(anchor_ord + s * 7).isoformat() for s in range(a[3] + 1, stop)]
        dup_key = lambda r: r[3]
    elif eff_freq == "market_day":
        expected_days = calendar.get("expectedTradingDays") or []
        if expected_days:
            for d in expected_days:
                kind, ordinal = period_key(d)
                if kind != "daily" or date.fromordinal(ordinal).isoformat() != d:
                    raise StatisticalBlock("市场交易日历需要有效的 YYYY-MM-DD 日期。")
            unique_cal = sorted(set(expected_days))
            idx_map = {d: i for i, d in enumerate(unique_cal)}
            rows = []
            for key, label, vals in raw_rows:
                if label not in idx_map:
                    raise StatisticalBlock(f"观测日期「{label}」不在给定的市场交易日历中。")
                rows.append((key, label, vals, idx_map[label], label))
            calendar_status = "verified"
            def between_fn(a, b):
                cnt = max(0, b[3] - a[3] - 1)
                stop = min(b[3], a[3] + 1 + 1000)
                return cnt, [unique_cal[i] for i in range(a[3] + 1, stop)]
            dup_key = lambda r: r[3]
        else:
            calendar_status = "unverified"
            observation_order_used = bool(calendar.get("observationOrder", False))
            rows = [(key, label, vals, idx if observation_order_used else key, label)
                    for idx, (key, label, vals) in enumerate(raw_rows)]
            if observation_order_used:
                def between_fn(a, b):
                    return b[3] - a[3] - 1, [r[1] for r in rows[a[3]+1:min(b[3], a[3]+1001)]]
                dup_key = lambda r: r[0]
            else:
                def between_fn(a, b):
                    labels = []
                    cnt = 0
                    for d in range(a[0] + 1, b[0]):
                        if date.fromordinal(d).weekday() < 5:
                            cnt += 1
                            if len(labels) < 1000:
                                labels.append(date.fromordinal(d).isoformat())
                    return cnt, labels
                dup_key = lambda r: r[0]
    else:
        rows = [(key, label, vals, key, period_label(label_freq, key)) for key, label, vals in raw_rows]
        def between_fn(a, b):
            cnt = max(0, b[3] - a[3] - 1)
            stop = min(b[3], a[3] + 1 + 1000)
            return cnt, [period_label(label_freq, k) for k in range(a[3] + 1, stop)]
        dup_key = lambda r: r[3]

    conflicts = []
    for _, group in groupby(rows, key=dup_key):
        items = list(group)
        if len(items) > 1:
            matches = [dict(zip(columns, r[2])) for r in items]
            conflicts.append(items[0][4] + " " + json.dumps(matches, ensure_ascii=False))
    if conflicts:
        raise StatisticalBlock("重复日期，需先核对冲突数值并处理重复记录。" + "；".join(conflicts))

    before = snapshot(rows, between_fn)
    missing = {c: [r[1] for r in rows if r[2][i] is None] for i, c in enumerate(columns)}
    complete = [r for r in rows if None not in r[2]]
    if not complete:
        raise StatisticalBlock("所选变量没有完整观测。")
    after = snapshot(complete, between_fn)
    blocks = []
    for row in complete:
        if not blocks or between_fn(blocks[-1][-1], row)[0] > 0:
            blocks.append([])
        blocks[-1].append(row)
    loss = len(rows) - len(complete)
    audit = dict(
        frequency=eff_freq, before=before, after=after, duplicates=[],
        wasUnsorted=was_unsorted, missingByColumn=missing, alignmentLoss=loss,
        alignmentLossByColumn={c: loss - len(missing[c]) for c in columns},
        trimmedStart=rows.index(complete[0]),
        trimmedEnd=len(rows) - rows.index(complete[-1]) - 1,
        segments=[span(block) for block in blocks],
    )
    if structural_empty_months is not None:
        audit["structuralEmptyMonths"] = structural_empty_months
        calendar_status = "verified"
    if calendar_status:
        audit["calendarStatus"] = calendar_status
    if date_offset_count is not None:
        audit["dateOffsetCount"] = date_offset_count
    if observation_order_used:
        audit["observationOrderUsed"] = True
    return _finalize_blocks(blocks, columns, strategy, audit, after)

def _finalize_blocks(blocks, columns, strategy, audit, after):
    if strategy == "continuous" and len(blocks) > 1:
        raise StatisticalBlock(
            f"时间缺口始于 {after['gaps'][0]}，共 {after['gapCount']} 期。"
            "请选择最长连续区间或分段差分，不自动插值。",
            code="time_gap",
        )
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
