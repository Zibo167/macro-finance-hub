import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadOfficial } from "../snapshot";

const tool = "scripts/macro-data/update_official.py";
const kit = "macro-handoff-v2/data";
const hash = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
const text = (path: string) => readFileSync(path, "utf8");
const cn = text(join(kit, "cn_vintages.csv"));
const days = text(join(kit, "us/ust_daily.csv")).split(/\r?\n/).filter(line => line.startsWith("2025-12-"));

// Repackage the reviewed observations in the feed's namespace/field structure.
// Test-only mutations and raw XML never enter the checked-in static snapshots.
const entries = days.map(row => {
  const [date, short, long] = row.split(",");
  return '<entry><content type="application/xml"><m:properties>' +
    "<d:NEW_DATE>" + date + "T00:00:00</d:NEW_DATE>" +
    "<d:BC_10YEAR>" + long + "</d:BC_10YEAR><d:BC_2YEAR>" + short + "</d:BC_2YEAR>" +
    "</m:properties></content></entry>";
});
const xml = '<feed xmlns="http://www.w3.org/2005/Atom" xmlns:d="http://schemas.microsoft.com/ado/2007/08/dataservices" ' +
  'xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata">' +
  "<title>DailyTreasuryYieldCurveRateData</title><updated>2026-11-24T08:56:22Z</updated>" +
  entries.join("") + "</feed>";

let scratch: string, root: string, archive: string, input: string;
beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "macro-data-"));
  root = join(scratch, "official");
  archive = join(scratch, "archive");
  input = join(scratch, "input.xml");
});
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

function command(args: string[], expected = 0, simulateTimeout = false) {
  const launch = simulateTimeout ? ["-c",
    "import sys; sys.path.insert(0, 'scripts/macro-data'); import update_official as u; " +
    "from unittest.mock import patch; " +
    "patch('urllib.request.build_opener', side_effect=TimeoutError('timeout')).start(); sys.exit(u.main())",
  ] : [tool];
  const result = spawnSync(process.platform === "win32" ? "python" : "python3", [
    "-B", ...launch, "--root", root, "--archive", archive, ...args,
  ], { encoding: "utf8", timeout: 15_000, env: { ...process.env, PYTHONUTF8: "1" } });
  expect(result.status, result.error?.message ?? result.stderr).toBe(expected);
  return result.stdout + result.stderr;
}

const indexBytes = () => text(join(root, "index.json"));
const current = (): string => JSON.parse(indexBytes()).current;
const status = (): unknown => JSON.parse(text(join(root, "status.json")));
const snapshot = (id = current()) => join(root, "snapshots", id);
const importXml = (body: string, expected = 0, period = "202512") => {
  writeFileSync(input, body);
  return command(["import", "--xml", period, input], expected);
};

describe("US4 · XML / X2 · 隔离版本库", () => {
  it("首次失败留空，恢复后原值重导和只改 feed 时间都不发版", () => {
    expect(importXml("<html>Bad gateway</html>", 1)).toContain("unavailable");
    expect(status()).toMatchObject({ state: "unavailable", error: expect.stringContaining("暂缺") });
    expect(existsSync(join(root, "index.json"))).toBe(false);
    // The local archive is private. Other checkouts can use the same reviewed dates and yields offline.
    const reviewed = JSON.parse(text(join(kit, "manifest.json")));
    const expectedDigest: string = reviewed.us.month_crosscheck.sha256_source_bytes;
    const raw = join(".handoff/official-inputs", expectedDigest + ".xml");
    const firstFeed = existsSync(raw) ? text(raw) : xml;
    if (existsSync(raw)) expect(hash(firstFeed)).toBe(expectedDigest);
    expect(importXml(firstFeed)).toContain("activated");
    expect(command(["seed"])).toContain("unchanged");
    const before = indexBytes();
    expect(importXml(xml)).toContain("unchanged");
    expect(importXml(xml.replace("08:56:22Z", "08:57:00Z"))).toContain("unchanged");
    expect(indexBytes()).toBe(before);
    expect(status()).toMatchObject({ state: "ready", error: null });
    expect(readdirSync(join(root, "snapshots"))).toEqual([current()]);
    expect(text(join(archive, hash(xml) + ".xml"))).toBe(xml);
  });

  it.each([
    ["错误页", "<html>Unexpected error</html>", "Unexpected XML feed"],
    ["缺 2Y", xml.replaceAll("BC_2YEAR", "BAD"), "BC_2YEAR"],
    ["重复日期", xml.replace("</feed>", entries[0] + "</feed>"), "Duplicate Treasury date"],
    ["非数值", xml.replace("4.09", "NaN"), "Invalid percentage"],
    ["混入其他月份", xml.replace("2025-12-01", "2025-11-28"), "Out-of-period"],
    ["重复字段", xml.replace("</m:properties>", "<d:BC_2YEAR>0</d:BC_2YEAR></m:properties>"), "duplicate"],
    ["分页", xml.replace("</feed>", '<link rel="next"/></feed>'), "Paged XML feed"],
    ["外域", xml.replace("<feed ", '<feed xml:base="https://example.com/" '), "Invalid Treasury URL"],
    ["文档声明", "<!DOCTYPE feed>" + xml, "Unsafe XML"],
    ["缺交易日", xml.replace(entries[0], ""), "Missing previously observed"],
    ["全月无配对", xml.replaceAll(/<d:BC_2YEAR>[^<]+/g, "<d:BC_2YEAR>"), "Insufficient paired days"],
  ])("%s 时指针与上一版本字节不变", (_, body, error) => {
    command(["seed"]);
    const before = indexBytes();
    const original = text(join(snapshot(), "us/ust_daily.csv"));
    expect(importXml(body, 1)).toContain(error);
    expect(indexBytes()).toBe(before);
    expect(text(join(snapshot(), "us/ust_daily.csv"))).toBe(original);
    expect(status()).toMatchObject({ state: "stale", error: expect.stringContaining("保留") });
  });

  it("限时、限长、限时段并检查整月缺口，失败后可用同一输入恢复", () => {
    command(["seed"]);
    const before = indexBytes();
    expect(command(["import", "--fetch", "202512"], 1, true)).toContain("TimeoutError");
    expect(status()).toMatchObject({ state: "stale" });
    expect(importXml(xml, 1, "2025")).toContain("missing Treasury month");
    expect(importXml(xml, 1, "202513")).toContain("YYYYMM");
    expect(importXml(xml.padEnd(12_000_001), 1)).toContain("oversized");
    expect(indexBytes()).toBe(before);
    importXml(xml);
    expect(status()).toMatchObject({ state: "ready" });
    expect(indexBytes()).toBe(before);
  });

  it("NULL 退到上个配对日、保留零收益率，报告有摘要和修订数，回退不删除版本", async () => {
    command(["seed"]);
    const first = current();
    const patch = xml.replace("<d:BC_2YEAR>3.47</d:BC_2YEAR></m:properties></content></entry></feed>",
      '<d:BC_2YEAR m:null="true"/></m:properties></content></entry></feed>')
      .replace("<d:BC_2YEAR>3.54", "<d:BC_2YEAR>0");
    importXml(patch);
    const second = current();
    const before = indexBytes();
    expect(second).not.toBe(first);
    const folder = snapshot();
    expect(text(join(folder, "us/ust_daily.csv"))).toContain("2025-12-01,0,4.09,409.00");
    expect(text(join(folder, "us/ust_coverage.csv"))).toContain("2025-12,2025-12-30,22,21,missing_leg");
    const quality = text(join(folder, "quality.json"));
    const manifest = text(join(folder, "manifest.json"));
    expect(JSON.parse(quality)).toMatchObject({ changes: { revisedDates: 2, changedMonths: ["2025-12"] } });
    expect(JSON.parse(before).versions[1]).toMatchObject({
      manifestSha256: hash(manifest), qualitySha256: hash(quality),
    });
    expect(JSON.parse(manifest).us.sources.at(-1)).toMatchObject({
      sha256_source_bytes: hash(patch), periods: ["2025-12"],
    });
    const state = await loadOfficial(async path => readFileSync(join(scratch, path)));
    expect(state.state, state.error ?? "").toBe("ready");
    expect(state.snapshot?.months.at(-1)).toMatchObject({
      validCount: 21, lastPairDate: "2025-12-30", qualityFlag: "missing_leg",
    });
    expect(importXml(patch)).toContain("unchanged");
    expect(indexBytes()).toBe(before);
    command(["rollback"]);
    expect(current()).toBe(first);
    command(["rollback", "--target", second]);
    expect(current()).toBe(second);
    expect(readdirSync(join(root, "snapshots")).sort()).toEqual([first, second].sort());
    const fallback = await loadOfficial(async path => path.includes("/" + second + "/quality.json")
      ? Buffer.from("{}") : readFileSync(join(scratch, path)));
    expect(fallback.state).toBe("stale");
    expect(fallback.snapshot?.snapshotId).toBe(first);
    writeFileSync(join(snapshot(first), "quality.json"), "{}");
    expect(command(["rollback"], 1)).toContain("verification failed");
    expect(current()).toBe(second);
  });

  it("审核长表只能新增版本，拒绝篡改、歧义或未审域名，批内任一错误就不切换", () => {
    command(["seed"]);
    const before = indexBytes();
    const data = join(scratch, "cn.csv");
    writeFileSync(input, xml.replace("<d:BC_2YEAR>3.54", "<d:BC_2YEAR>0"));
    const args = ["import", "--xml", "202512", input, "--reviewed-cn", data];
    for (const invalid of [
      cn.replace("7.3,", "8.3,"),
      cn.trimEnd() + "\n" + cn.split(/\r?\n/)[1].replace("first", "ambiguous"),
      cn.replace("jrb.ningbo.gov.cn", "jrb.ningbo.gov.cn.example.com"),
    ]) {
      writeFileSync(data, invalid);
      command(args, 1);
      expect(indexBytes()).toBe(before);
    }
    const revision = cn.trimEnd().split(/\r?\n/).at(-1)!.replace("first", "revision")
      .replace("2026-01-15", "2026-01-16");
    writeFileSync(data, cn.trimEnd() + "\n" + revision + "\n");
    command(args);
    expect(JSON.parse(text(join(snapshot(), "quality.json")))).toMatchObject({
      cn: { factCount: 8 }, changes: { addedFacts: 1, revisedDates: 1 },
    });
    expect(command(args)).toContain("unchanged");
  });

  it("拒绝遭改写的初始 CSV，即使候选目录中尚无任何快照", () => {
    const data = join(scratch, "data");
    cpSync(kit, data, { recursive: true });
    writeFileSync(join(data, "cn_vintages.csv"), cn.replace("7.3", "7.2"));
    expect(command(["--data", data, "seed"], 1)).toContain("SHA-256 mismatch");
    expect(status()).toMatchObject({ state: "unavailable" });
    expect(existsSync(join(root, "index.json"))).toBe(false);
  });
});
