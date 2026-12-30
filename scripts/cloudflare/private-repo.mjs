/**
 * D1-backed Choice V3 private research repository.
 * Matches scripts/private-server/repository.py behavior & wire contract 1-to-1.
 */
import { TOPICS, buildBundle, comparisonWarnings, topicRequiredCodes, withUnitCaveats } from "./private-topics.mjs";

export class RepoError extends Error {
  constructor(status, code = "") {
    super(code || String(status));
    this.status = status;
    this.code = code;
  }
}

function isValidIsoDate(year, month, day) {
  return year >= 1 && month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month);
}

function daysInMonth(year, month) {
  return new Date(Date.UTC(year < 100 ? year + 400 : year, month, 0)).getUTCDate();
}

function pad4(n) {
  return String(n).padStart(4, "0");
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

export function bounds(period) {
  if (typeof period !== "string") throw new RepoError(400);
  if (/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(period)) {
    const y = Number(period.slice(0, 4));
    const m = Number(period.slice(5, 7));
    const d = Number(period.slice(8, 10));
    if (!isValidIsoDate(y, m, d)) throw new RepoError(400);
    return [period, period];
  }
  if (!/^[0-9]{4}(?:-(?:Q[1-4]|[0-9]{2}))?$/.test(period)) {
    throw new RepoError(400);
  }
  const y = Number(period.slice(0, 4));
  if (y < 1) throw new RepoError(400);
  if (period.length === 4) {
    return [`${pad4(y)}-01-01`, `${pad4(y)}-12-31`];
  }
  const isQuarter = period[5] === "Q";
  const endMonth = isQuarter ? 3 * Number(period[6]) : Number(period.slice(5, 7));
  if (endMonth < 1 || endMonth > 12) throw new RepoError(400);
  const startMonth = isQuarter ? endMonth - 2 : endMonth;
  return [
    `${pad4(y)}-${pad2(startMonth)}-01`,
    `${pad4(y)}-${pad2(endMonth)}-${pad2(daysInMonth(y, endMonth))}`,
  ];
}

function periodOfDate(isoDate, frequency) {
  const y = isoDate.slice(0, 4);
  const m = Number(isoDate.slice(5, 7));
  if (frequency === "Q") {
    return `${y}-Q${Math.floor((m + 2) / 3)}`;
  }
  if (frequency === "M") {
    return isoDate.slice(0, 7);
  }
  return isoDate;
}

function slot(period, freq) {
  const year = Number(period.slice(0, 4));
  if (freq === "Q") return year * 4 + Number(period.slice(6)) - 1;
  return year * 12 + Number(period.slice(5)) - 1;
}

function computeGaps(points, freq) {
  const missing = [];
  if (freq === "M" || freq === "Q") {
    const base = freq === "Q" ? 4 : 12;
    for (let idx = 0; idx + 1 < points.length; idx++) {
      const a = slot(points[idx].period, freq);
      const b = slot(points[idx + 1].period, freq);
      for (let s = a + 1; s < b; s++) {
        const year = Math.floor(s / base);
        const i = s % base;
        missing.push(freq === "Q" ? `${pad4(year)}-Q${i + 1}` : `${pad4(year)}-${pad2(i + 1)}`);
      }
    }
  }
  return { gapSlots: missing.length, missingPeriods: missing };
}

function computeStats(points) {
  const samples = [];
  for (const pt of points) {
    if (pt.value !== null && pt.value !== undefined) samples.push(pt.value);
  }
  const n = samples.length;
  const ordered = [...samples].sort((a, b) => a - b);

  const quantile = (p) => {
    if (!n) return null;
    const rank = (n - 1) * p;
    const low = Math.floor(rank);
    const high = Math.ceil(rank);
    return ordered[low] + (rank - low) * (ordered[high] - ordered[low]);
  };

  let mean = null;
  let stdDev = null;
  if (n > 0) {
    let sum = 0;
    for (const v of samples) sum += v;
    mean = sum / n;
    if (n > 1) {
      let sq = 0;
      for (const v of samples) {
        const d = v - mean;
        sq += d * d;
      }
      stdDev = Math.sqrt(sq / (n - 1));
    }
  }

  let latestPercentile = null;
  if (n > 0) {
    const latest = samples[n - 1];
    let le = 0;
    for (const v of samples) if (v <= latest) le++;
    latestPercentile = (100 * le) / n;
  }

  return {
    count: points.length,
    validCount: n,
    latest: n ? samples[n - 1] : null,
    prev: n > 1 ? samples[n - 2] : null,
    min: n ? ordered[0] : null,
    max: n ? ordered[n - 1] : null,
    mean,
    stdDev,
    p25: quantile(0.25),
    median: quantile(0.5),
    p75: quantile(0.75),
    latestPercentile,
  };
}

function toMonthly(points, freq, firstMonth, lastMonth) {
  const months = new Map();
  for (const pt of points) {
    const month = freq === "Q" ? bounds(pt.period)[1].slice(0, 7) : pt.period.slice(0, 7);
    if (month >= firstMonth && month <= lastMonth && (!months.has(month) || pt.value !== null)) {
      months.set(month, {
        ...pt,
        period: month,
        obsDate: pt.obsDate || (freq === "D" || freq === "W" ? pt.period : null),
      });
    }
  }
  return [...months.values()];
}

function isPartialMonth(month, start, end) {
  const y = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7));
  const last = daysInMonth(y, m);
  if (end && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(end) && end.slice(0, 7) === month && Number(end.slice(8, 10)) < last) {
    return true;
  }
  if (start && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(start) && start.slice(0, 7) === month && Number(start.slice(8, 10)) > 1) {
    return true;
  }
  return false;
}

function deltaUnit(unit) {
  if (unit === "%") return "个百分点";
  return unit || "较基期变化";
}

function csvCell(v) {
  if (v === null || v === undefined) return "";
  const s = String(v);
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function unpackPoints(rawChunks) {
  const points = [];
  for (const chunkJson of rawChunks) {
    const tuples = JSON.parse(chunkJson);
    for (const t of tuples) {
      const val = t[2] ?? null;
      if (val !== null && (typeof val !== "number" || !Number.isFinite(val))) {
        throw new RepoError(503);
      }
      points.push({
        period: t[0],
        obsDate: t[1] ?? null,
        value: val,
        publishDate: t[3] ?? null,
        flags: t[4] || "",
      });
    }
  }
  return points;
}

function filterPoints(allPoints, meta, { start = null, end = null, limit = null, monthly = false } = {}) {
  const first = start === null ? "0001-01-01" : bounds(start)[0];
  const last = end === null ? "9999-12-31" : bounds(end)[1];
  if (first > last) throw new RepoError(400);
  if (limit !== null && (!Number.isInteger(limit) || limit < 1 || limit > 10000)) {
    throw new RepoError(400);
  }
  const freq = meta.frequency;
  const lo = periodOfDate(first, freq);
  const hi = periodOfDate(last, freq);

  let filtered = allPoints.filter((pt) => pt.period >= lo && pt.period <= hi);
  if (limit !== null && filtered.length > limit) {
    filtered = filtered.slice(filtered.length - limit);
  }
  if (monthly) {
    return toMonthly(filtered, freq, periodOfDate(first, "M"), periodOfDate(last, "M"));
  }
  return filtered.map((pt) => ({ ...pt }));
}

export class D1Repository {
  constructor(db) {
    this.db = db;
    this._catalogCache = null;
  }

  async snapshotReady() {
    const row = await this.db
      .prepare("SELECT value FROM private_meta WHERE key = 'snapshot_ready'")
      .first();
    return Boolean(row && row.value === "1");
  }

  async _loadCatalog() {
    if (this._catalogCache) return this._catalogCache;
    const rowsRes = await this.db
      .prepare("SELECT meta_json FROM private_catalog ORDER BY CASE record_type WHEN 'raw' THEN 0 ELSE 1 END, code ASC")
      .all();
    const rows = rowsRes.results || [];
    if (rows.length > 0) {
      this._catalogCache = rows.map((r) => withUnitCaveats(JSON.parse(r.meta_json)));
      return this._catalogCache;
    }
    const row = await this.db
      .prepare("SELECT value FROM private_meta WHERE key = 'catalog'")
      .first();
    if (!row) throw new RepoError(503);
    this._catalogCache = JSON.parse(row.value).map(withUnitCaveats);
    return this._catalogCache;
  }

  async _loadSeriesMap(codes) {
    if (!codes.length) return new Map();
    const unique = [...new Set(codes)];
    const chunksByCode = new Map(unique.map((c) => [c, []]));

    // D1 allows up to 100 bound parameters per query; batch by 60 to stay well within limits.
    for (let i = 0; i < unique.length; i += 60) {
      const slice = unique.slice(i, i + 60);
      const placeholders = slice.map(() => "?").join(",");
      const sql = `SELECT code, chunk_idx, points_json FROM private_series_chunks WHERE code IN (${placeholders}) ORDER BY code, chunk_idx`;
      const res = await this.db.prepare(sql).bind(...slice).all();
      for (const row of res.results || []) {
        chunksByCode.get(row.code)?.push(row.points_json);
      }
    }

    const pointsByCode = new Map();
    for (const [code, chunks] of chunksByCode.entries()) {
      pointsByCode.set(code, unpackPoints(chunks));
    }
    return pointsByCode;
  }

  async getOverview(month = null) {
    const monthsRow = await this.db
      .prepare("SELECT value FROM private_meta WHERE key = 'overview_months'")
      .first();
    if (!monthsRow) throw new RepoError(503);
    const availableMonths = JSON.parse(monthsRow.value);

    if (month === null || month === undefined) {
      const latestRow = await this.db
        .prepare("SELECT value FROM private_meta WHERE key = 'overview_latest'")
        .first();
      if (!latestRow) throw new RepoError(503);
      return {
        month: null,
        items: JSON.parse(latestRow.value),
        availableMonths,
      };
    }

    if (typeof month !== "string" || !/^[0-9]{4}-[0-9]{2}$/.test(month)) {
      throw new RepoError(400);
    }
    // Validate calendar month
    bounds(month);
    if (month === "0001-01") throw new RepoError(400);
    const row = await this.db
      .prepare("SELECT items_json FROM private_overview_month WHERE month = ?")
      .bind(month)
      .first();
    const latestRow = await this.db
      .prepare("SELECT value FROM private_meta WHERE key = 'overview_latest'")
      .first();
    if (!latestRow) throw new RepoError(503);
    const latestItems = JSON.parse(latestRow.value);
    const y = Number(month.slice(0, 4));
    const m = Number(month.slice(5, 7));
    const prev = m === 1 ? `${pad4(y - 1)}-12` : `${pad4(y)}-${pad2(m - 1)}`;
    if (row) {
      const parsed = JSON.parse(row.items_json);
      if (Array.isArray(parsed)) {
        return { month, items: parsed, availableMonths };
      }
      // Compact map format: { [code]: [value, previousCalendarMonth] }
      const hydrated = latestItems.map((item) => {
        const pair = parsed[item.code];
        return {
          position: item.position,
          code: item.code,
          market: item.market,
          label: item.label,
          displayUnit: item.displayUnit || "",
          period: month,
          value: Array.isArray(pair) ? (pair[0] ?? null) : null,
          previousCalendarMonth: Array.isArray(pair) ? (pair[1] ?? null) : null,
          previousPeriod: prev,
          pointInTimeReady: false,
        };
      });
      return { month, items: hydrated, availableMonths };
    }
    // Month not in history: return the 16 watchlist items with null values for that month (matches LEFT JOIN behavior).
    const emptyItems = latestItems.map((item) => ({
      position: item.position,
      code: item.code,
      market: item.market,
      label: item.label,
      displayUnit: item.displayUnit || "",
      period: month,
      value: null,
      previousCalendarMonth: null,
      previousPeriod: prev,
      pointInTimeReady: false,
    }));
    return { month, items: emptyItems, availableMonths };
  }

  async listCatalog({ kind = null, topic = null, frequency = null, q = null, batch = null } = {}) {
    if (kind !== null && kind !== undefined && !["all", "raw", "derived"].includes(kind)) {
      throw new RepoError(400);
    }
    if (topic !== null && topic !== undefined && (typeof topic !== "string" || !(topic in TOPICS))) {
      throw new RepoError(400);
    }
    if (frequency !== null && frequency !== undefined && !["D", "W", "M", "Q"].includes(frequency)) {
      throw new RepoError(400);
    }
    let batchNum = null;
    if (batch !== null && batch !== undefined) {
      if ((typeof batch !== "string" && typeof batch !== "number") || !/^[0-9]{1,6}$/.test(String(batch))) {
        throw new RepoError(400);
      }
      batchNum = Number(batch);
    }
    if (q !== null && q !== undefined && (typeof q !== "string" || q.length > 128)) {
      throw new RepoError(400);
    }

    const catalog = await this._loadCatalog();
    const needle = (q || "").toLowerCase().replace(/\s+/g, "");

    const items = catalog.filter((m) => {
      if (kind === "raw" && m.recordType !== "raw") return false;
      if (kind === "derived" && m.recordType !== "derived") return false;
      if (batchNum !== null) {
        if (m.recordType !== "raw" || m.batch !== batchNum) return false;
      }
      if (topic && !m.topics.includes(topic)) return false;
      if (frequency && m.frequency !== frequency) return false;
      if (needle) {
        const hay = `${m.code}${m.name}`.toLowerCase().replace(/\s+/g, "");
        if (!hay.includes(needle)) return false;
      }
      return true;
    });
    return { items };
  }

  async _select(codes) {
    if (!Array.isArray(codes) || codes.length < 1 || codes.length > 8) {
      throw new RepoError(400);
    }
    for (const code of codes) {
      if (typeof code !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(code)) {
        throw new RepoError(400);
      }
    }
    if (new Set(codes).size !== codes.length) throw new RepoError(400);
    const catalog = await this._loadCatalog();
    const byCode = new Map(catalog.map((m) => [m.code, m]));
    const metas = [];
    for (const code of codes) {
      if (!byCode.has(code)) throw new RepoError(404);
      metas.push(byCode.get(code));
    }
    return metas;
  }

  async getSeriesDetail({ code, start = null, end = null, limit = null }) {
    const [meta] = await this._select([code]);
    const seriesMap = await this._loadSeriesMap([code]);
    const points = filterPoints(seriesMap.get(code) || [], meta, { start, end, limit });
    return {
      meta,
      observations: points,
      gaps: computeGaps(points, meta.frequency),
      stats: computeStats(points),
    };
  }

  async compareSeries({
    codes,
    start = null,
    end = null,
    align = "exact",
    normalize = false,
    transform = null,
    baseMode = "first_valid",
    basePeriod = null,
    eomMode = "independent_eom",
    excludeIncompleteMonth = false,
  }) {
    if (!["exact", "monthly_eom", "raw_overlay"].includes(align) || typeof normalize !== "boolean") {
      throw new RepoError(400);
    }
    const effTransform = transform ?? (normalize ? "index100" : "raw");
    if (!["raw", "delta", "index100"].includes(effTransform)) throw new RepoError(400);
    if (!["first_valid", "common_first", "custom"].includes(baseMode)) throw new RepoError(400);
    if (basePeriod !== null && (typeof basePeriod !== "string" || !basePeriod.trim())) throw new RepoError(400);
    if (baseMode === "custom" && effTransform !== "raw") bounds(basePeriod?.trim());
    if (!["independent_eom", "last_common_date"].includes(eomMode)) throw new RepoError(400);
    if (typeof excludeIncompleteMonth !== "boolean") throw new RepoError(400);

    const metas = await this._select(codes);
    const seriesMap = await this._loadSeriesMap(codes);
    const warnings = comparisonWarnings(metas);

    const rawByCode = new Map();
    for (const meta of metas) {
      const points = filterPoints(seriesMap.get(meta.code) || [], meta, { start, end, monthly: false });
      // A month/quarter can overlap the range while its observation is still in the future.
      rawByCode.set(meta.code, align === "monthly_eom" && end?.length === 10
        ? points.filter(pt => !pt.obsDate || pt.obsDate <= end) : points);
    }

    const alignedByCode = new Map();
    if (align === "monthly_eom") {
      const firstM = periodOfDate(start === null ? "0001-01-01" : bounds(start)[0], "M");
      const lastM = periodOfDate(end === null ? "9999-12-31" : bounds(end)[1], "M");
      const datedCodes = metas.filter((m) => m.frequency === "D" || m.frequency === "W").map((m) => m.code);

      if (eomMode === "last_common_date" && datedCodes.length >= 2) {
        const byMonthDate = new Map();
        const allMonths = new Set();
        for (const code of datedCodes) {
          const mMap = new Map();
          for (const pt of rawByCode.get(code)) {
            if (pt.value === null) continue;
            const obsDay = pt.obsDate || pt.period;
            const month = obsDay.slice(0, 7);
            if (month >= firstM && month <= lastM) {
              if (!mMap.has(month)) mMap.set(month, new Map());
              mMap.get(month).set(obsDay, pt);
              allMonths.add(month);
            }
          }
          byMonthDate.set(code, mMap);
        }
        const commonByMonth = new Map();
        for (const month of [...allMonths].sort()) {
          let inter = null;
          for (const code of datedCodes) {
            const datesSet = new Set(byMonthDate.get(code).get(month)?.keys() || []);
            if (inter === null) inter = datesSet;
            else {
              for (const d of inter) {
                if (!datesSet.has(d)) inter.delete(d);
              }
            }
          }
          if (inter && inter.size > 0) {
            commonByMonth.set(month, [...inter].sort().at(-1));
          }
        }
        for (const meta of metas) {
          if (datedCodes.includes(meta.code)) {
            const pts = [];
            for (const [month, day] of commonByMonth.entries()) {
              const src = byMonthDate.get(meta.code).get(month).get(day);
              pts.push({ ...src, period: month, obsDate: day });
            }
            alignedByCode.set(meta.code, pts);
          } else {
            alignedByCode.set(meta.code, toMonthly(rawByCode.get(meta.code), meta.frequency, firstM, lastM));
          }
        }
      } else {
        for (const meta of metas) {
          alignedByCode.set(meta.code, toMonthly(rawByCode.get(meta.code), meta.frequency, firstM, lastM));
        }
      }

      if (excludeIncompleteMonth) {
        let removedPartial = false;
        for (const [code, pts] of alignedByCode.entries()) {
          const filtered = pts.filter((pt) => !isPartialMonth(pt.period, start, end));
          if (filtered.length !== pts.length) removedPartial = true;
          alignedByCode.set(code, filtered);
        }
        if (removedPartial) {
          warnings.push("已按设定排除受起止日期月中截断的未完整月。");
        }
      }
    } else {
      for (const meta of metas) {
        alignedByCode.set(meta.code, rawByCode.get(meta.code).map((pt) => ({ ...pt })));
      }
    }

    let commonPeriod = null;
    if ((effTransform === "delta" || effTransform === "index100") && baseMode === "common_first") {
      let inter = null;
      for (const meta of metas) {
        const s = new Set(alignedByCode.get(meta.code).filter((pt) => pt.value !== null).map((pt) => pt.period));
        if (inter === null) inter = s;
        else {
          for (const p of inter) if (!s.has(p)) inter.delete(p);
        }
      }
      if (inter && inter.size > 0) {
        commonPeriod = [...inter].sort((a, b) => {
          const ba = bounds(a)[0];
          const bb = bounds(b)[0];
          if (ba !== bb) return ba < bb ? -1 : 1;
          return a < b ? -1 : a > b ? 1 : 0;
        })[0];
      } else {
        warnings.push("所选序列在当前区间内没有共同有效基期，请调整区间或改选逐列首期。");
      }
    }

    const columnMeta = {};
    const series = [];
    const axes = new Map();
    const obsDateAxes = new Map();

    for (const meta of metas) {
      const points = alignedByCode.get(meta.code).map((pt) => ({ ...pt }));
      const byPeriod = new Map(points.map((pt) => [pt.period, pt.value]));
      let reqBase = null;
      if (effTransform === "delta" || effTransform === "index100") {
        if (baseMode === "custom" && basePeriod) {
          reqBase = basePeriod.trim();
        } else if (baseMode === "common_first") {
          reqBase = commonPeriod;
        } else {
          reqBase = points.find((pt) => pt.value !== null)?.period ?? null;
        }
      }

      const baseVal = reqBase !== null && byPeriod.has(reqBase) ? byPeriod.get(reqBase) : null;
      const suggested = points.find((pt) => pt.value !== null && pt.value !== 0)?.period ?? null;
      let status = "ok";
      let directionFlipped = false;
      let effBasePeriod = baseVal !== null ? reqBase : null;
      let displayUnit = meta.unit;

      if (effTransform === "delta") {
        displayUnit = deltaUnit(meta.unit);
        if (baseVal === null) {
          status = "missing_base";
          warnings.push(`${meta.name} 在指定基准期无有效观测，较基期变化留空。`);
          for (const pt of points) pt.value = null;
        } else {
          for (const pt of points) pt.value = pt.value !== null ? pt.value - baseVal : null;
        }
      } else if (effTransform === "index100") {
        displayUnit = "基期=100";
        if (baseVal === null) {
          status = "missing_base";
          warnings.push(`${meta.name} 在基准期无有效观测，基期=100 留空。`);
          for (const pt of points) pt.value = null;
        } else if (baseVal === 0) {
          status = "zero_base";
          effBasePeriod = null;
          const hint = suggested ? `（如 ${suggested}）` : "";
          warnings.push(
            `${meta.name} 在基准期 ${reqBase} 数值为 0，无法作基期=100 分母（已禁止静默更换基期）；请改用「较基期变化」或显式改选非零基准期${hint}。`,
          );
          for (const pt of points) pt.value = null;
        } else {
          if (baseVal < 0) {
            status = "negative_base";
            directionFlipped = true;
            warnings.push(
              `${meta.name} 基准期 ${reqBase} 为负值（${baseVal}），按基期=100 比值换算会翻转全部涨跌方向；对利差、增速等可过零序列，建议改用「较基期变化」以保留原始方向与单位。`,
            );
          }
          for (const pt of points) {
            pt.value = pt.value === null || pt.value === 0 ? pt.value : (pt.value / baseVal) * 100;
          }
        }
      }

      columnMeta[meta.code] = {
        basePeriod: effBasePeriod,
        baseValue: baseVal,
        requestedBasePeriod: reqBase,
        status,
        directionFlipped,
        suggestedBasePeriod: status === "zero_base" ? suggested : null,
        originalUnit: meta.unit,
        displayUnit,
        transform: effTransform,
      };
      series.push({ meta, observations: points });
      if (align !== "raw_overlay") {
        const axis = new Map();
        const oAxis = new Map();
        for (const pt of points) {
          axis.set(pt.period, pt.value);
          oAxis.set(pt.period, pt.obsDate || (["D", "W"].includes(meta.frequency) ? pt.period : null));
        }
        axes.set(meta.code, axis);
        obsDateAxes.set(meta.code, oAxis);
      }
    }

    const rows = [];
    let hasDateMismatch = false;
    let hasPartialMonth = false;
    if (axes.size > 0) {
      const periodSet = new Set();
      for (const axis of axes.values()) {
        for (const p of axis.keys()) periodSet.add(p);
      }
      const periods = [...periodSet].sort((a, b) => {
        const ba = bounds(a)[0];
        const bb = bounds(b)[0];
        if (ba !== bb) return ba < bb ? -1 : 1;
        return a < b ? -1 : a > b ? 1 : 0;
      });
      for (const period of periods) {
        const values = {};
        const obsDates = {};
        const distinctDates = new Set();
        for (const [k, axis] of axes.entries()) {
          values[k] = axis.has(period) ? axis.get(period) : null;
          const d = obsDateAxes.get(k)?.get(period) ?? null;
          obsDates[k] = d;
          if (d) distinctDates.add(d);
        }
        const dateMismatch = align === "monthly_eom" && distinctDates.size > 1;
        if (dateMismatch) hasDateMismatch = true;
        const partial = align === "monthly_eom" && isPartialMonth(period, start, end);
        if (partial) hasPartialMonth = true;
        const asOf = distinctDates.size > 0 ? [...distinctDates].sort().at(-1) : null;
        rows.push({ period, values, obsDates, asOf, partial, dateMismatch });
      }
      const hasFullOverlap = rows.some((r) => Object.values(r.values).every((v) => v !== null));
      if (!hasFullOverlap) {
        if (align === "exact" && new Set(metas.map((m) => m.frequency)).size > 1) {
          warnings.push("混频序列没有完全相同的有效观察期，可显式选择月末降频或独立日期轴。");
        } else {
          warnings.push("所选区间没有共同有效观察期，空档未插值。");
        }
      }
    }
    if (hasDateMismatch && eomMode === "independent_eom") {
      warnings.push(
        "部分月份各列实际观测末日不同（详见各列日期标注）；派生同日利差仍按最后共同交易日计算，不会用不同日期末值相减覆盖，可切换「最后共同日」对照。",
      );
    }
    if (hasPartialMonth && !excludeIncompleteMonth) {
      warnings.push("区间包含月中截断的未完整月（表中已标注最后观测日与「未完整月」），可勾选「排除未完整月」。");
    }

    return {
      align,
      normalized: effTransform === "index100",
      transform: effTransform,
      baseMode,
      eomMode,
      excludeIncompleteMonth,
      columnMeta,
      series,
      rows,
      warnings,
    };
  }

  async getTopicBundle(topicId) {
    if (typeof topicId !== "string" || !(topicId in TOPICS)) {
      throw new RepoError(400);
    }
    const { items } = await this.listCatalog({ topic: topicId });
    const needed = topicRequiredCodes(topicId, items);
    const seriesMap = await this._loadSeriesMap(needed);
    const readPoints = (meta, monthly = false) =>
      filterPoints(seriesMap.get(meta.code) || [], meta, { monthly });
    return buildBundle(topicId, items, readPoints);
  }

  async exportSeriesCsv({
    codes,
    start = null,
    end = null,
    align = "exact",
    eomMode = "independent_eom",
    excludeIncompleteMonth = false,
  }) {
    const result = await this.compareSeries({
      codes,
      start,
      end,
      align,
      normalize: false,
      eomMode,
      excludeIncompleteMonth,
    });
    const columns = result.series.map((entry) => ({
      code: entry.meta.code,
      frequency: entry.meta.frequency,
      unit: entry.meta.unit,
      recordType: entry.meta.recordType,
    }));
    const info = {
      sourceKind: "private",
      point_in_time_ready: 0,
      align,
      eomMode,
      excludeIncompleteMonth,
      columns,
      warnings: result.warnings,
    };
    const lines = [`# macro-finance-private-v3 ${JSON.stringify(info)}`];
    if (align === "raw_overlay") {
      lines.push("code,period,obsDate,value");
      for (const entry of result.series) {
        for (const pt of entry.observations) {
          lines.push(
            [entry.meta.code, pt.period, pt.obsDate, pt.value].map(csvCell).join(","),
          );
        }
      }
    } else {
      lines.push(["period", ...codes].map(csvCell).join(","));
      for (const row of result.rows) {
        lines.push([row.period, ...codes.map((c) => row.values[c])].map(csvCell).join(","));
      }
    }
    return lines.join("\r\n") + "\r\n";
  }
}
