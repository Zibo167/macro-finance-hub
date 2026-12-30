"""Per-request, immutable Choice V3 reader. No paths or SQL come from HTTP inputs."""
import calendar
import csv
from datetime import date
import io
import json
import math
import os
from pathlib import Path
import re
import sqlite3
import statistics

from paths import private_dir, standalone
from research_topics import NAMES, TOPICS, annotate, build_bundle, comparison_warnings


def open_readonly(directory: Path) -> sqlite3.Connection:
    path = private_dir(directory) / "choice.sqlite3"
    if not standalone(path) or any(os.path.lexists(path.with_name(path.name + suffix))
                                   for suffix in ("-wal", "-shm", "-journal")):
        raise sqlite3.OperationalError("需要独立的只读快照")
    db = sqlite3.connect(path.as_uri() + "?mode=ro&immutable=1", uri=True)
    try:
        db.execute("PRAGMA query_only=ON")
        db.execute("PRAGMA trusted_schema=OFF")
        db.execute("PRAGMA temp_store=MEMORY")
    except BaseException:
        db.close()
        raise
    return db


def _bounds(period: str) -> tuple[date, date]:
    """Match the public workbench's inclusive calendar-overlap selection."""
    if not isinstance(period, str):
        raise ValueError
    if re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", period):
        day = date.fromisoformat(period)
        return day, day
    if not re.fullmatch(r"[0-9]{4}(?:-(?:Q[1-4]|[0-9]{2}))?", period):
        raise ValueError
    year = int(period[:4])
    if len(period) == 4:
        return date(year, 1, 1), date(year, 12, 31)
    quarter = period[5] == "Q"
    month = 3 * int(period[6]) if quarter else int(period[5:])
    first = date(year, month - 2 if quarter else month, 1)
    return first, date(year, month, calendar.monthrange(year, month)[1])


def _period(day: date, frequency: str) -> str:
    if frequency == "Q":
        return f"{day.year:04d}-Q{(day.month + 2) // 3}"
    if frequency == "M":
        return day.isoformat()[:7]
    return day.isoformat()


def _previous_month(month: str) -> str:
    first, _ = _bounds(month)
    if first == date.min:
        raise ValueError
    return date.fromordinal(first.toordinal() - 1).isoformat()[:7]


def _slot(period: str, freq: str) -> int:
    index = int(period[:4]) * (4 if freq == "Q" else 12)
    return index + int(period[6:] if freq == "Q" else period[5:]) - 1


def _gaps(points, freq):
    missing = []
    # Trading and weekly calendars are source-specific. Only M/Q have known slots.
    if freq in ("M", "Q"):
        for a, b in zip(points, points[1:]):
            for slot in range(_slot(a["period"], freq) + 1, _slot(b["period"], freq)):
                year, i = divmod(slot, 4 if freq == "Q" else 12)
                missing.append(f"{year:04d}-Q{i + 1}" if freq == "Q" else f"{year:04d}-{i + 1:02d}")
    return dict(gapSlots=len(missing), missingPeriods=missing)


def _stats(points):
    samples = [pt["value"] for pt in points if pt["value"] is not None]
    ordered = sorted(samples)
    n = len(samples)

    def quantile(p):
        if n:
            rank = (n - 1) * p
            low = math.floor(rank)
            return ordered[low] + (rank - low) * (ordered[math.ceil(rank)] - ordered[low])

    return dict(count=len(points), validCount=n,
                latest=samples[-1] if n else None, prev=samples[-2] if n > 1 else None,
                min=ordered[0] if n else None, max=ordered[-1] if n else None,
                mean=statistics.fmean(samples) if n else None,
                stdDev=statistics.stdev(samples) if n > 1 else None,
                p25=quantile(.25), median=quantile(.5), p75=quantile(.75),
                latestPercentile=100 * sum(v <= samples[-1] for v in samples) / n if n else None)


def _monthly(points, freq, first, last):
    # Preserve the actual obsDate even though the alignment key becomes a month.
    months = {}
    for point in points:
        period = point["period"]
        month = _bounds(period)[1].isoformat()[:7] if freq == "Q" else period[:7]
        if first <= month <= last and (month not in months or point["value"] is not None):
            months[month] = dict(point, period=month, obsDate=point["obsDate"] or (period if freq in ("D", "W") else None))
    return list(months.values())


def _is_partial_month(month: str, start: str | None, end: str | None) -> bool:
    year, m = int(month[:4]), int(month[5:7])
    last_day = calendar.monthrange(year, m)[1]
    if end and re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", end) and end[:7] == month and int(end[8:10]) < last_day:
        return True
    if start and re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", start) and start[:7] == month and int(start[8:10]) > 1:
        return True
    return False


def _delta_unit(unit: str) -> str:
    if unit == "%":
        return "个百分点"
    return unit or "较基期变化"


class Repository:
    def __init__(self, directory: Path):
        self.db = open_readonly(directory)
        self.db.row_factory = sqlite3.Row

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.db.close()

    def get_overview(self, month=None):
        if month is None:
            rows = self.db.execute("""
                SELECT position,market,label,code,display_unit,period,value,previous_calendar_month
                FROM watch_latest ORDER BY position""")
        else:
            if not isinstance(month, str) or not re.fullmatch(r"[0-9]{4}-[0-9]{2}", month):
                raise ValueError
            previous = _previous_month(month)
            rows = self.db.execute("""
                SELECT w.position,l.market,w.label,w.code,l.display_unit,? AS period,
                       t.value,p.value AS previous_calendar_month
                FROM watchlist w
                LEFT JOIN watch_history t ON w.code=t.code AND t.period=?
                LEFT JOIN watch_history p ON w.code=p.code AND p.period=?
                LEFT JOIN watch_latest l ON w.code=l.code
                ORDER BY w.position""", (month, month, previous))
        items = [dict(position=r["position"], code=r["code"], market=r["market"], label=r["label"],
                      displayUnit=r["display_unit"] or "", period=r["period"], value=r["value"],
                      previousCalendarMonth=r["previous_calendar_month"],
                      previousPeriod=_previous_month(r["period"]), pointInTimeReady=False)
                 for r in rows]
        months = [r[0] for r in self.db.execute("""
            SELECT DISTINCT t.period FROM watch_history t JOIN watchlist w ON w.code=t.code
            ORDER BY t.period DESC""")]
        return dict(month=month, items=items, availableMonths=months)

    def _catalog(self, kind, batch):
        watch = {r[0] for r in self.db.execute("SELECT code FROM watchlist")}
        if kind != "derived":
            for row in self.db.execute("""
                SELECT s.series_id AS code,s.name,s.provider,s.publisher,s.frequency,s.unit,
                       s.first_period AS firstPeriod,s.last_period AS lastPeriod,
                       s.valid_count AS validCount,s.gap_slots AS gapSlots,s.notes,a.batch
                FROM series s LEFT JOIN additions a USING(series_id)
                WHERE (? IS NULL OR a.batch=?) ORDER BY s.series_id""", (batch, batch)):
                yield annotate(dict(row, recordType="raw"), watch)
        if kind != "raw" and batch is None:
            for code, unit, lo, hi, count in self.db.execute("""
                SELECT metric,unit,min(period),max(period),count(value)
                FROM signals GROUP BY metric,unit ORDER BY metric"""):
                freq = "Q" if "-Q" in hi else "M" if len(hi) == 7 else "D"
                gaps = _slot(hi, freq) - _slot(lo, freq) + 1 - count if freq in ("M", "Q") else 0
                yield annotate(dict(recordType="derived", code=code, name=NAMES.get(code, code),
                                    provider="Choice", publisher="派生计算", frequency=freq, unit=unit,
                                    firstPeriod=lo, lastPeriod=hi, validCount=count, gapSlots=gaps,
                                    notes="按快照原始序列复算，仅保留满足配对和公式条件的观察期。", batch=None), watch)

    def list_catalog(self, kind=None, topic=None, frequency=None, q=None, batch=None):
        if kind not in (None, "all", "raw", "derived"):
            raise ValueError
        if topic is not None and (not isinstance(topic, str) or topic not in TOPICS):
            raise ValueError
        if frequency not in (None, "D", "W", "M", "Q"):
            raise ValueError
        if batch is not None:
            if type(batch) not in (str, int) or not re.fullmatch("[0-9]{1,6}", str(batch)):
                raise ValueError
            batch = int(batch)
        if q is not None and (not isinstance(q, str) or len(q) > 128):
            raise ValueError
        needle = "".join((q or "").casefold().split())
        return {"items": [m for m in self._catalog(kind, batch)
                          if (not topic or topic in m["topics"])
                          and (not frequency or frequency == m["frequency"])
                          and needle in "".join((m["code"] + m["name"]).casefold().split())]}

    def _select(self, codes):
        if not isinstance(codes, (list, tuple)) or not 1 <= len(codes) <= 8:
            raise ValueError
        for code in codes:
            if not isinstance(code, str) or not re.fullmatch("[A-Za-z0-9][A-Za-z0-9_.-]{0,127}", code):
                raise ValueError
        if len(codes) != len(set(codes)):
            raise ValueError
        by_code = {entry["code"]: entry for entry in self._catalog(None, None)}
        if any(code not in by_code for code in codes):
            raise KeyError
        return [by_code[code] for code in codes]

    def _points(self, meta, start=None, end=None, limit=None, monthly=False):
        first = date.min if start is None else _bounds(start)[0]
        last = date.max if end is None else _bounds(end)[1]
        if first > last or (limit is not None and (type(limit) is not int or not 1 <= limit <= 10000)):
            raise ValueError
        freq = meta["frequency"]
        params = (meta["code"], _period(first, freq), _period(last, freq), limit or -1)
        if meta["recordType"] == "raw":
            result = self.db.execute("""
                SELECT period,obs_date,value,publish_date,flags FROM observations
                WHERE series_id=? AND period BETWEEN ? AND ? ORDER BY period DESC LIMIT ?""", params)
        else:
            result = self.db.execute("""
                SELECT period,CASE WHEN length(period)=10 THEN period END,value,NULL,NULL
                FROM signals WHERE metric=? AND period BETWEEN ? AND ?
                ORDER BY period DESC LIMIT ?""", params)
        points = []
        for period, day, value, pub, flags in result:
            if (not isinstance(period, str) or _period(_bounds(period)[0], freq) != period or
                    (day is not None and not re.match("[0-9]", day)) or
                    (value is not None and not math.isfinite(value))):
                raise sqlite3.DataError("无效的观察期或观测值")
            points.append(dict(period=period, obsDate=day, value=value,
                               publishDate=pub or None, flags=flags or ""))
        points.reverse()
        if monthly:
            return _monthly(points, freq, _period(first, "M"), _period(last, "M"))
        return points

    def get_series_detail(self, code, start=None, end=None, limit=None):
        meta, = self._select([code])
        points = self._points(meta, start, end, limit)
        return dict(meta=meta, observations=points, gaps=_gaps(points, meta["frequency"]),
                    stats=_stats(points))

    def compare_series(
        self,
        codes,
        start=None,
        end=None,
        align="exact",
        normalize=False,
        transform=None,
        baseMode="first_valid",
        basePeriod=None,
        eomMode="independent_eom",
        excludeIncompleteMonth=False,
    ):
        if align not in ("exact", "monthly_eom", "raw_overlay") or type(normalize) is not bool:
            raise ValueError
        eff_transform = transform if transform is not None else ("index100" if normalize else "raw")
        if eff_transform not in ("raw", "delta", "index100"):
            raise ValueError
        if baseMode not in ("first_valid", "common_first", "custom"):
            raise ValueError
        if basePeriod is not None and (not isinstance(basePeriod, str) or not basePeriod.strip()):
            raise ValueError
        if baseMode == "custom" and eff_transform != "raw":
            if basePeriod is None:
                raise ValueError
            _bounds(basePeriod.strip())
        if eomMode not in ("independent_eom", "last_common_date"):
            raise ValueError
        if type(excludeIncompleteMonth) is not bool:
            raise ValueError

        metas = self._select(codes)
        warnings = comparison_warnings(metas)
        raw_points_by_code = {}
        for meta in metas:
            points = self._points(meta, start, end, monthly=False)
            # Calendar overlap alone can include a later month/quarter-end observation.
            if align == "monthly_eom" and end and len(end) == 10:
                points = [pt for pt in points if not pt["obsDate"] or pt["obsDate"] <= end]
            raw_points_by_code[meta["code"]] = points

        # Build aligned per-series observations before applying any value transformation.
        aligned_by_code = {}
        if align == "monthly_eom":
            first_m = _period(date.min if start is None else _bounds(start)[0], "M")
            last_m = _period(date.max if end is None else _bounds(end)[1], "M")
            dated_codes = [m["code"] for m in metas if m["frequency"] in ("D", "W")]
            if eomMode == "last_common_date" and len(dated_codes) >= 2:
                # Group each daily/weekly series by month -> {obsDate: point}
                by_month_date = {}
                all_months = set()
                for code in dated_codes:
                    m_map = {}
                    for pt in raw_points_by_code[code]:
                        if pt["value"] is None:
                            continue
                        obs_day = pt["obsDate"] or pt["period"]
                        month = obs_day[:7]
                        if first_m <= month <= last_m:
                            m_map.setdefault(month, {})[obs_day] = pt
                            all_months.add(month)
                    by_month_date[code] = m_map
                common_by_month = {}
                for month in sorted(all_months):
                    sets = [set(by_month_date[c].get(month, {}).keys()) for c in dated_codes]
                    inter = set.intersection(*sets) if sets else set()
                    if inter:
                        common_by_month[month] = max(inter)
                for meta in metas:
                    code = meta["code"]
                    if code in dated_codes:
                        pts = []
                        for month, day in sorted(common_by_month.items()):
                            src = by_month_date[code][month][day]
                            pts.append(dict(src, period=month, obsDate=day))
                        aligned_by_code[code] = pts
                    else:
                        aligned_by_code[code] = _monthly(raw_points_by_code[code], meta["frequency"], first_m, last_m)
            else:
                for meta in metas:
                    aligned_by_code[meta["code"]] = _monthly(
                        raw_points_by_code[meta["code"]], meta["frequency"], first_m, last_m
                    )
            if excludeIncompleteMonth:
                removed_partial = False
                for code, pts in list(aligned_by_code.items()):
                    filtered = [pt for pt in pts if not _is_partial_month(pt["period"], start, end)]
                    if len(filtered) != len(pts):
                        removed_partial = True
                    aligned_by_code[code] = filtered
                if removed_partial:
                    warnings.append("已按设定排除受起止日期月中截断的未完整月。")
        else:
            for meta in metas:
                aligned_by_code[meta["code"]] = [dict(pt) for pt in raw_points_by_code[meta["code"]]]

        # Compute base periods & apply transform strictly without silent zero-base skipping.
        common_period = None
        if eff_transform in ("delta", "index100") and baseMode == "common_first":
            valid_sets = [
                {pt["period"] for pt in aligned_by_code[m["code"]] if pt["value"] is not None}
                for m in metas
            ]
            common_all = set.intersection(*valid_sets) if valid_sets else set()
            if common_all:
                common_period = min(common_all, key=lambda p: (_bounds(p)[0], p))
            else:
                warnings.append("所选序列在当前区间内没有共同有效基期，请调整区间或改选逐列首期。")

        column_meta = {}
        series = []
        axes = {}
        obs_date_axes = {}
        for meta in metas:
            code = meta["code"]
            points = [dict(pt) for pt in aligned_by_code[code]]
            by_period = {pt["period"]: pt["value"] for pt in points}
            req_base = None
            if eff_transform in ("delta", "index100"):
                if baseMode == "custom" and basePeriod:
                    req_base = basePeriod.strip()
                elif baseMode == "common_first":
                    req_base = common_period
                else:
                    first_non_null = next((pt for pt in points if pt["value"] is not None), None)
                    req_base = first_non_null["period"] if first_non_null else None

            base_val = by_period.get(req_base) if req_base is not None else None
            suggested = next(
                (pt["period"] for pt in points if pt["value"] is not None and pt["value"] != 0),
                None,
            )
            status = "ok"
            direction_flipped = False
            eff_base_period = req_base if base_val is not None else None
            display_unit = meta["unit"]

            if eff_transform == "delta":
                display_unit = _delta_unit(meta["unit"])
                if base_val is None:
                    status = "missing_base"
                    warnings.append(f"{meta['name']} 在指定基准期无有效观测，较基期变化留空。")
                    for pt in points:
                        pt["value"] = None
                else:
                    for pt in points:
                        pt["value"] = pt["value"] - base_val if pt["value"] is not None else None
            elif eff_transform == "index100":
                display_unit = "基期=100"
                if base_val is None:
                    status = "missing_base"
                    warnings.append(f"{meta['name']} 在基准期无有效观测，基期=100 留空。")
                    for pt in points:
                        pt["value"] = None
                elif base_val == 0:
                    status = "zero_base"
                    eff_base_period = None
                    hint = f"（如 {suggested}）" if suggested else ""
                    warnings.append(
                        f"{meta['name']} 在基准期 {req_base} 数值为 0，无法作基期=100 分母（已禁止静默更换基期）；"
                        f"请改用「较基期变化」或显式改选非零基准期{hint}。"
                    )
                    for pt in points:
                        pt["value"] = None
                else:
                    if base_val < 0:
                        status = "negative_base"
                        direction_flipped = True
                        warnings.append(
                            f"{meta['name']} 基准期 {req_base} 为负值（{base_val}），按基期=100 比值换算会翻转全部涨跌方向；"
                            "对利差、增速等可过零序列，建议改用「较基期变化」以保留原始方向与单位。"
                        )
                    for pt in points:
                        if pt["value"] is not None:
                            pt["value"] = pt["value"] / base_val * 100 or 0.0

            column_meta[code] = {
                "basePeriod": eff_base_period,
                "baseValue": base_val,
                "requestedBasePeriod": req_base,
                "status": status,
                "directionFlipped": direction_flipped,
                "suggestedBasePeriod": suggested if status == "zero_base" else None,
                "originalUnit": meta["unit"],
                "displayUnit": display_unit,
                "transform": eff_transform,
            }
            series.append(dict(meta=meta, observations=points))
            if align != "raw_overlay":
                axes[code] = {pt["period"]: pt["value"] for pt in points}
                obs_date_axes[code] = {
                    pt["period"]: pt["obsDate"] or (pt["period"] if meta["frequency"] in ("D", "W") else None)
                    for pt in points
                }

        rows = []
        has_date_mismatch = False
        has_partial_month = False
        if axes:
            periods = set().union(*axes.values())
            for period in sorted(periods, key=lambda p: (_bounds(p)[0], p)):
                vals = {k: axis.get(period) for k, axis in axes.items()}
                odates = {k: obs_date_axes[k].get(period) for k in axes}
                distinct_dates = {d for d in odates.values() if d}
                mismatch = align == "monthly_eom" and len(distinct_dates) > 1
                if mismatch:
                    has_date_mismatch = True
                partial = align == "monthly_eom" and _is_partial_month(period, start, end)
                if partial:
                    has_partial_month = True
                as_of = max(distinct_dates) if distinct_dates else None
                rows.append(dict(
                    period=period,
                    values=vals,
                    obsDates=odates,
                    asOf=as_of,
                    partial=partial,
                    dateMismatch=mismatch,
                ))
            if not any(all(v is not None for v in r["values"].values()) for r in rows):
                if align == "exact" and len({m["frequency"] for m in metas}) > 1:
                    warnings.append("混频序列没有完全相同的有效观察期，可显式选择月末降频或独立日期轴。")
                else:
                    warnings.append("所选区间没有共同有效观察期，空档未插值。")
        if has_date_mismatch and eomMode == "independent_eom":
            warnings.append(
                "部分月份各列实际观测末日不同（详见各列日期标注）；"
                "派生同日利差仍按最后共同交易日计算，不会用不同日期末值相减覆盖，可切换「最后共同日」对照。"
            )
        if has_partial_month and not excludeIncompleteMonth:
            warnings.append("区间包含月中截断的未完整月（表中已标注最后观测日与「未完整月」），可勾选「排除未完整月」。")

        return dict(
            align=align,
            normalized=eff_transform == "index100",
            transform=eff_transform,
            baseMode=baseMode,
            eomMode=eomMode,
            excludeIncompleteMonth=excludeIncompleteMonth,
            columnMeta=column_meta,
            series=series,
            rows=rows,
            warnings=warnings,
        )

    def get_topic_bundle(self, topic_id):
        if not isinstance(topic_id, str) or topic_id not in TOPICS:
            raise ValueError
        entries = self.list_catalog(topic=topic_id)["items"]
        return build_bundle(topic_id, entries, self._points)

    def export_series_csv(
        self, codes, start=None, end=None, align="exact",
        eomMode="independent_eom", excludeIncompleteMonth=False,
    ):
        result = self.compare_series(
            codes, start, end, align,
            eomMode=eomMode, excludeIncompleteMonth=excludeIncompleteMonth,
        )
        columns = [{key: entry["meta"][key] for key in ("code", "frequency", "unit", "recordType")}
                   for entry in result["series"]]
        info = dict(sourceKind="private", point_in_time_ready=0, align=align, columns=columns,
                    eomMode=eomMode, excludeIncompleteMonth=excludeIncompleteMonth,
                    warnings=result["warnings"])
        stream = io.StringIO(newline="")
        stream.write("# macro-finance-private-v3 " + json.dumps(info, ensure_ascii=False) + "\r\n")
        writer = csv.writer(stream)
        if align == "raw_overlay":
            writer.writerow(["code", "period", "obsDate", "value"])
            for entry in result["series"]:
                for pt in entry["observations"]:
                    writer.writerow([entry["meta"]["code"], pt["period"], pt["obsDate"], pt["value"]])
        else:
            writer.writerow(["period", *codes])
            for row in result["rows"]:
                writer.writerow([row["period"], *(row["values"][code] for code in codes)])
        return stream.getvalue()
