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

// Keep the summation order and rounding identical to repository._stats.
function compensatedSum(values) {
  let total = 0;
  let correction = 0;
  for (const value of values) {
    const updated = total + value;
    correction += Math.abs(total) >= Math.abs(value)
      ? (total - updated) + value : (value - updated) + total;
    total = updated;
  }
  return total + correction;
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
    mean = compensatedSum(samples) / n;
    if (n > 1) {
      const sq = compensatedSum(samples.map(v => (v - mean) * (v - mean)));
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
  // Overlapping quarters still map only to in-range end-month buckets.
  const months = new Map();
  for (const pt of points) {
    const month = freq === "Q" ? bounds(pt.period)[1].slice(0, 7) : pt.period.slice(0, 7);
    if (month >= firstMonth && month <= lastMonth && (!months.has(month) || pt.value !== null)) {
      months.set(month, { ...pt, period: month });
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

// Mirrors metrics_check.PAIRS, plus the two-stage earnings yield spread.
const PAIRS = new Map([
  ["cn_aaa_3y_gov_bp", ["cn_mtn_aaa_3y", "cn_gov_3y", 100]],
  ["cn_aa_3y_gov_bp", ["cn_mtn_aa_3y", "cn_gov_3y", 100]],
  ["cn_aa_aaa_bp", ["cn_mtn_aa_3y", "cn_mtn_aaa_3y", 100]],
  ["cn_gov_30y_10y_bp", ["cn_gov_30y", "cn_gov_10y", 100]],
  ["gl_brent_wti_usd", ["gl_brent_spot_month", "gl_wti_spot_month", 1]],
  ["us_10y_2y_bp", ["us_ust_10y", "us_ust_2y", 100]],
  ["cn_10y_1y_bp", ["cn_gov_10y", "cn_gov_1y", 100]],
  ["cn_10y_2y_bp", ["cn_gov_10y", "cn_gov_2y", 100]],
  ["cn_minus_us_10y_bp", ["cn_gov_10y", "us_ust_10y", 100]],
  ["cn_m1_m2_pp", ["cn_m1_yoy", "cn_m2_yoy", 1]],
  ["cn_cpi_ppi_pp", ["cn_cpi_yoy", "cn_ppi_yoy", 1]],
  ["cn_orders_stock_pts", ["cn_pmi_new_orders", "cn_pmi_inventory", 1]],
  ["cn_fiscal_growth_pp", ["cn_fiscal_exp_ytd_yoy", "cn_fiscal_rev_ytd_yoy", 1]],
  ["us_10y_3m_bp", ["us_ust_10y", "us_ust_3m", 100]],
  ["us_breakeven_10y_pp", ["us_ust_10y", "us_tips_10y", 1]],
  ["us_cpi_core_pp", ["us_cpi_yoy", "us_core_cpi_yoy", 1]],
  ["cn_lpr_5y_1y_bp", ["cn_lpr_5y", "cn_lpr_1y", 100]],
  ["cn_hs300_ey_gov10_pp", ["cn_hs300_ey_pct", "cn_gov_10y", 1]],
]);

function exportColumn({ code, frequency, unit, recordType }, displayUnit) {
  const column = { code, frequency, unit, displayUnit, recordType };
  if (recordType === "derived" && PAIRS.has(code)) {
    const [left, right, multiplier] = PAIRS.get(code);
    column.formulaInputs = { legs: [left, right], multiplier, pairing: "same_obs_date" };
  }
  return column;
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
        obsDate: t[1] === "" ? null : t[1] ?? null,
        value: val,
        publishDate: t[3] ?? null,
        flags: t[4] || "",
      });
    }
  }
  return points;
}

const STRICT = "strict_obs_date";
const OVERLAP = "calendar_period_overlap";

function cutoffMetaFor(mode) {
  if (mode !== STRICT && mode !== OVERLAP) throw new RepoError(400);
  return {
    mode, unknownObsDatePolicy: "conservative_period_bounds",
    excludedByCutoffCount: 0, excludedUnknownObsDateCount: 0, pointInTimeReady: false,
  };
}

function cutoffWarnings(meta, start, end) {
  if (meta.mode === OVERLAP && (start || end)) {
    return ["当前采用「日历期间重叠浏览」口径：只要月/季期间与起止区间重叠即纳入，不按观察日严格截断；如需严格截止请切换为「严格观察日期截断」。"];
  }
  const count = meta.excludedUnknownObsDateCount;
  if (count) {
    return [`严格观察日期截断已对缺少实际观察日的观测采用保守期末/期初边界，排除 ${count} 条可能越界的记录；严格观察日仍不代表实时发布可得（point_in_time_ready = 0）。`];
  }
  return [];
}

function filterPoints(allPoints, meta, {
  start = null, end = null, limit = null, monthly = false, cutoff = cutoffMetaFor(STRICT),
} = {}) {
  const first = start === null ? "0001-01-01" : bounds(start)[0];
  const last = end === null ? "9999-12-31" : bounds(end)[1];
  if (first > last) throw new RepoError(400);
  if (limit !== null && (!Number.isInteger(limit) || limit < 1 || limit > 10000)) {
    throw new RepoError(400);
  }
  const freq = meta.frequency;
  const lo = periodOfDate(first, freq);
  const hi = periodOfDate(last, freq);

  let filtered = allPoints.filter((pt) => {
    if (pt.period < lo || pt.period > hi) return false;
    let range;
    try {
      range = bounds(pt.period);
      if (periodOfDate(range[0], freq) !== pt.period) throw new RepoError(503);
      if (pt.obsDate !== null) {
        if (pt.obsDate.length !== 10) throw new RepoError(503);
        range = bounds(pt.obsDate);
      }
    } catch {
      throw new RepoError(503);
    }
    if (cutoff.mode === STRICT && (range[0] < first || range[1] > last)) {
      cutoff.excludedByCutoffCount++;
      if (pt.obsDate === null) cutoff.excludedUnknownObsDateCount++;
      return false;
    }
    return true;
  });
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
    this._pinnedSnapshot = null;
  }

  async _resolveSnapshot() {
    // Cache the in-flight lookup too, so concurrent reads share the same pointer.
    if (!this._pinnedSnapshot) {
      this._snapshotLookup ??= this._readSnapshot();
      this._pinnedSnapshot = await this._snapshotLookup;
    }
    return this._pinnedSnapshot;
  }

  async _readSnapshot() {
    try {
      const { results } = await this.db.prepare(
        "SELECT key,value FROM private_meta WHERE key IN ('active_snapshot_id','snapshot_ready')",
      ).all();
      const meta = new Map(results.map(r => [r.key, r.value]));
      if (meta.has("active_snapshot_id")) {
        const snapshotId = meta.get("active_snapshot_id");
        const row = await this.db.prepare(
          "SELECT status,content_digest,created_at,verified_at FROM private_snapshots WHERE snapshot_id = ?",
        ).bind(snapshotId).first();
        if (row?.status !== "verified") throw new RepoError(503);
        return { mode: "v2", snapshotId, contentDigest: row.content_digest,
          createdAt: row.created_at, verifiedAt: row.verified_at };
      }
      if (meta.get("snapshot_ready") === "1") {
        return { mode: "legacy", snapshotId: "legacy-v3", contentDigest: null, createdAt: null, verifiedAt: null };
      }
    } catch {
      throw new RepoError(503);
    }
    throw new RepoError(503);
  }

  async snapshotReady() {
    try {
      await this._resolveSnapshot();
      return true;
    } catch {
      return false;
    }
  }

  async _provenance() {
    const { snapshotId, contentDigest } = await this._resolveSnapshot();
    return { snapshotId, contentDigest, extractedAt: new Date().toISOString().slice(0, 19) + "Z" };
  }

  async _meta(key) {
    const { mode, snapshotId } = await this._resolveSnapshot();
    const row = mode === "v2"
      ? await this.db.prepare("SELECT value FROM private_snapshot_meta_v2 WHERE snapshot_id = ? AND key = ?")
        .bind(snapshotId, key).first()
      : await this.db.prepare("SELECT value FROM private_meta WHERE key = ?").bind(key).first();
    if (!row) throw new RepoError(503);
    return JSON.parse(row.value);
  }

  async _loadCatalog() {
    if (this._catalogCache) return this._catalogCache;
    const { mode, snapshotId } = await this._resolveSnapshot();
    const order = " ORDER BY CASE record_type WHEN 'raw' THEN 0 ELSE 1 END, code ASC";
    const stmt = mode === "v2"
      ? this.db.prepare("SELECT meta_json FROM private_catalog_v2 WHERE snapshot_id = ?" + order).bind(snapshotId)
      : this.db.prepare("SELECT meta_json FROM private_catalog" + order);
    const { results } = await stmt.all();
    const items = !results.length && mode === "legacy"
      ? await this._meta("catalog") : results.map(r => JSON.parse(r.meta_json));
    this._catalogCache = items.map(m => withUnitCaveats({ ...m, pointInTimeReady: false }));
    return this._catalogCache;
  }

  async _loadSeriesMap(codes) {
    const { mode, snapshotId } = await this._resolveSnapshot();
    if (!codes.length) return new Map();
    const unique = [...new Set(codes)];
    const chunksByCode = new Map(unique.map((c) => [c, []]));

    // D1 allows up to 100 bound parameters per query; batch by 60 to stay well within limits.
    for (let i = 0; i < unique.length; i += 60) {
      const slice = unique.slice(i, i + 60);
      const placeholders = slice.map(() => "?").join(",");
      const tail = `code IN (${placeholders}) ORDER BY code, chunk_idx`;
      const stmt = mode === "v2"
        ? this.db.prepare("SELECT code,chunk_idx,points_json FROM private_series_chunks_v2 WHERE snapshot_id = ? AND " + tail)
          .bind(snapshotId, ...slice)
        : this.db.prepare("SELECT code,chunk_idx,points_json FROM private_series_chunks WHERE " + tail).bind(...slice);
      const res = await stmt.all();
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
    const { mode, snapshotId } = await this._resolveSnapshot();
    const availableMonths = await this._meta("overview_months");
    const latestItems = (await this._meta("overview_latest")).map(item => ({ ...item, pointInTimeReady: false }));

    if (month === null || month === undefined) {
      return {
        month: null,
        items: latestItems,
        availableMonths,
      };
    }

    if (typeof month !== "string" || !/^[0-9]{4}-[0-9]{2}$/.test(month)) {
      throw new RepoError(400);
    }
    // Validate calendar month
    bounds(month);
    if (month === "0001-01") throw new RepoError(400);
    const row = mode === "v2"
      ? await this.db.prepare("SELECT items_json FROM private_overview_month_v2 WHERE snapshot_id = ? AND month = ?")
        .bind(snapshotId, month).first()
      : await this.db.prepare("SELECT items_json FROM private_overview_month WHERE month = ?").bind(month).first();
    const y = Number(month.slice(0, 4));
    const m = Number(month.slice(5, 7));
    const prev = m === 1 ? `${pad4(y - 1)}-12` : `${pad4(y)}-${pad2(m - 1)}`;
    if (row) {
      const parsed = JSON.parse(row.items_json);
      if (Array.isArray(parsed)) {
        return { month, items: parsed.map(item => ({ ...item, pointInTimeReady: false })), availableMonths };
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

  async getSeriesDetail({ code, start = null, end = null, limit = null, cutoffMode = STRICT }) {
    const cutoffMeta = cutoffMetaFor(cutoffMode);
    const [meta] = await this._select([code]);
    const seriesMap = await this._loadSeriesMap([code]);
    const points = filterPoints(seriesMap.get(code) || [], meta, { start, end, limit, cutoff: cutoffMeta });
    return {
      cutoffMode, cutoffMeta, snapshot: await this._provenance(),
      warnings: cutoffWarnings(cutoffMeta, start, end),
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
    cutoffMode = STRICT,
  }) {
    const cutoffMeta = cutoffMetaFor(cutoffMode);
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
      rawByCode.set(meta.code, filterPoints(seriesMap.get(meta.code) || [], meta, { start, end, cutoff: cutoffMeta }));
    }
    warnings.push(...cutoffWarnings(cutoffMeta, start, end));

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
            if (pt.value === null || pt.obsDate === null) continue;
            const obsDay = pt.obsDate;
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
        axes.set(meta.code, new Map(points.map(pt => [pt.period, pt])));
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
        const publishDates = {};
        const distinctDates = new Set();
        for (const [k, axis] of axes.entries()) {
          const pt = axis.get(period);
          values[k] = pt?.value ?? null;
          publishDates[k] = pt?.publishDate ?? null;
          const d = pt?.obsDate ?? null;
          obsDates[k] = d;
          if (d) distinctDates.add(d);
        }
        const dateMismatch = align === "monthly_eom" && distinctDates.size > 1;
        if (dateMismatch) hasDateMismatch = true;
        const partial = align === "monthly_eom" && isPartialMonth(period, start, end);
        if (partial) hasPartialMonth = true;
        const asOf = distinctDates.size > 0 ? [...distinctDates].sort().at(-1) : null;
        rows.push({ period, values, obsDates, publishDates, asOf, partial, dateMismatch });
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
      cutoffMode, cutoffMeta, snapshot: await this._provenance(),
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

  async exportSeriesCsv(options) {
    const result = await this.compareSeries(options);
    const { codes, start = null, end = null, basePeriod = null } = options;
    const { align, eomMode, excludeIncompleteMonth, transform, baseMode, cutoffMode, warnings } = result;
    const { snapshotId, contentDigest, extractedAt } = result.snapshot;
    const columns = result.series.map(({ meta }) => exportColumn(meta, result.columnMeta[meta.code].displayUnit));
    const info = {
      sourceKind: "private", point_in_time_ready: 0, snapshotId, snapshotDigest: contentDigest, extractedAt,
      cutoffMode, start, end, align, eomMode, excludeIncompleteMonth, transform, baseMode, basePeriod,
      columns, warnings,
    };
    if (transform !== "raw") info.columnMeta = result.columnMeta;
    const lines = [`# macro-finance-private-v3 ${JSON.stringify(info)}`];
    if (align === "raw_overlay") {
      lines.push("code,period,obsDate,publishDate,value");
      for (const entry of result.series) {
        for (const pt of entry.observations) {
          lines.push([entry.meta.code, pt.period, pt.obsDate, pt.publishDate, pt.value].map(csvCell).join(","));
        }
      }
    } else {
      lines.push(["period", "as_of", "partial", "date_mismatch",
        ...codes.flatMap(c => [c, `${c}__obs_date`, `${c}__publish_date`])].map(csvCell).join(","));
      for (const row of result.rows) {
        lines.push([row.period, row.asOf, row.partial, row.dateMismatch,
          ...codes.flatMap(c => [row.values[c], row.obsDates[c], row.publishDates[c]])].map(csvCell).join(","));
      }
    }
    return lines.join("\r\n") + "\r\n";
  }
}
