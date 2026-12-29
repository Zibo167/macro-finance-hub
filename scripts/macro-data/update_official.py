"""Manual, local-only import. Nothing is scheduled or deployed by this command."""
import argparse
import json
import os
import re
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import NamedTemporaryFile, TemporaryDirectory

from sources import (
    CN_FIELDS, FILES, digest, encode_csv, fetch, parse_xml, period_months,
    read_bytes, read_cn, read_daily, require, source_url, timestamp, treasury_files, utc_instant,
)

PROJECT = Path(__file__).resolve().parents[2]
PARSER = "macro-official-v1"
# The reviewed manifest is an independent trust anchor, not a digest supplied by an upload.
REVIEWED_MANIFEST = "ce9abcb05db09e48d4d4043fea947f66837efd5492f826d6217197db277f0117"


def json_bytes(value):
    return (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode()


def file_hashes(files):
    return {name: digest(files[name]) for name in sorted(FILES)}


def content_hash(files):
    return digest(json.dumps(file_hashes(files), separators=(",", ":")).encode())


def atomic(path, data):
    with NamedTemporaryFile(dir=path.parent, delete=False) as stream:
        temporary = Path(stream.name)
        stream.write(data)
        stream.flush()
        os.fsync(stream.fileno())
    try:
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def snapshot_dir(root, identifier):
    require(re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}", identifier), "Invalid snapshot ID")
    return root / "snapshots" / identifier


def read_snapshot(folder, version=None):
    raw = read_bytes(folder / "manifest.json")
    manifest = json.loads(raw)
    files = {name: read_bytes(folder / name) for name in FILES}
    require(file_hashes(files) == manifest["file_sha256"], "Extraction SHA-256 mismatch")
    us = manifest["us"]
    if version is None:
        require(digest(raw) == REVIEWED_MANIFEST, "Unrecognized review manifest")
        us["point_in_time_note"] = us["point_in_time"]
        us["point_in_time"] = "unverified"
        for ref in us["sources"]:
            ref["periods"] = period_months(ref["first"][:4])
    else:
        require(digest(raw) == version["manifestSha256"]
                and digest(read_bytes(folder / "quality.json")) == version["qualitySha256"]
                and manifest["snapshot_id"] == version["snapshotId"]
                and content_hash(files) == manifest["content_hash"] == version["contentHash"],
                "Snapshot verification failed")
    return manifest, files


def load(root, index, identifier):
    for version in index["versions"]:
        if version["snapshotId"] == identifier:
            return read_snapshot(snapshot_dir(root, identifier), version)
    raise ValueError("Unknown snapshot")


def check(files, manifest):
    """Re-evaluate daily formulas, monthly summaries, coverage and provenance before activation."""
    facts = read_cn(files[FILES[0]])
    observations = read_daily(files[FILES[1]])
    computed, coverage = treasury_files(observations)
    for name, data in computed.items():
        require(files[name] == data, "Formula, order or coverage mismatch in " + name)
    us, cn = manifest["us"], manifest["cn"]
    require(us["series"] == ["BC_2YEAR", "BC_10YEAR"] and us["daily_count"] == len(observations)
            and us["monthly_count"] == len(coverage) and us["point_in_time"] == "unverified"
            and us["units"] == {"*_pct": "percent", "*_bp": "basis_points", "valid_pairs": "count"}
            and cn["rows"] == len(facts) and cn["units"] == {"value_pct": "percent"},
            "Invalid series, units or observation counts")

    months = [row[0] for row in coverage]
    owners = {}
    for ref in us["sources"]:
        period = ref["url"].split("=")[-1]
        require(ref["url"] == source_url(period) and re.fullmatch("[a-f0-9]{64}", ref["sha256_source_bytes"]),
                "Invalid Treasury source")
        utc_instant(ref["feed_updated"])
        utc_instant(ref["local_saved_utc"])
        for month in ref["periods"]:
            require(month in period_months(period) and month not in owners, "Ambiguous Treasury source")
            owners[month] = ref
        dates = [d for d in observations if d[:7] in ref["periods"]]
        require(dates and ref["first"] <= min(dates) <= max(dates) <= ref["last"]
                and len(dates) <= ref["count"], "Source period mismatch")
    require(sorted(owners) == months, "Source coverage mismatch")

    # New months need a plausibility check as well as an explicit market-calendar disclaimer.
    # The current Eastern month is labelled provisional, never extrapolated to month end.
    today = datetime.now(timezone(timedelta(hours=-5))).date().isoformat()
    require(max(observations) <= today, "Future Treasury data")
    year_counts, incomplete = {}, []
    previous = None
    for month, _, total, paired, status in coverage:
        ordinal = int(month[:4]) * 12 + int(month[5:])
        require(previous is None or ordinal == previous + 1, "Missing Treasury month before " + month)
        previous = ordinal
        require(paired > 0 and (month == today[:7] or paired >= 15), "Insufficient paired days in " + month)
        year_counts[month[:4]] = year_counts.get(month[:4], 0) + paired
        if total != paired:
            incomplete.append({"month": month, "status": status, "missing": total - paired})
    observed_months = sorted({key[0] for key in facts})
    return {
        "us": {"monthCount": len(months), "validPairs": sum(year_counts.values()),
               "byYear": year_counts, "lastPairDate": coverage[-1][1], "missingLegs": incomplete,
               "partialMonth": months[-1] if months[-1] == today[:7] else None,
               "asOf": max(observations), "calendar": "not_independently_verified",
               "point_in_time": "unverified"},
        "cn": {"factCount": len(facts), "observationMonths": observed_months,
               "timePrecision": "Asia/Shanghai end of day", "coverage": "sparse_vintages"},
    }


def archive(folder, data, extension):
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / (digest(data) + extension)
    if path.exists():
        require(read_bytes(path) == data, "Raw archive integrity failure")
    else:
        atomic(path, data)


def import_files(args, manifest, files):
    require(args.xml or args.fetch or args.reviewed_cn, "Supply --xml, --fetch or --reviewed-cn")
    us = manifest["us"]
    observations = read_daily(files[FILES[1]])
    original = observations.copy()
    touched, changed = set(), set()
    for period, path in [*args.xml, *((p, None) for p in args.fetch)]:
        months = set(period_months(period))
        require(not touched.intersection(months), "Overlapping Treasury periods")
        touched.update(months)
        data = read_bytes(path) if path else fetch(period)
        block, ref = parse_xml(data, period)
        previous_dates = {day for day in original if day[:7] in months}
        require(previous_dates.issubset(block), "Missing previously observed Treasury dates")
        archive(args.archive, data, ".xml")
        replaced = {day[:7] for day, value in block.items() if original.get(day) != value}
        if not replaced:
            continue
        changed.update(replaced)
        observations.update({day: value for day, value in block.items() if day[:7] in replaced})
        for old in us["sources"]:
            old["periods"] = sorted(set(old["periods"]) - replaced)
        ref["periods"] = sorted(replaced)
        us["sources"] = [item for item in us["sources"] if item["periods"]] + [ref]
        if "month_crosscheck" in us and us["month_crosscheck"]["first"][:7] in replaced:
            del us["month_crosscheck"]

    if changed:
        derived, coverage = treasury_files(observations)
        files.update(derived)
        us["daily_count"], us["monthly_count"] = len(observations), len(coverage)
        us["period"] = f"{coverage[0][0]} / {coverage[-1][0]}"

    additions = 0
    if args.reviewed_cn:
        raw = read_bytes(args.reviewed_cn)
        facts = read_cn(raw)
        previous = read_cn(files[FILES[0]])
        for key, record in previous.items():
            require(key in facts and facts[key] == record, "Existing vintage changed or omitted")
        archive(args.archive, raw, ".csv")
        additions = len(facts) - len(previous)
        if additions:
            files[FILES[0]] = encode_csv(CN_FIELDS, (facts[key] for key in sorted(facts)))
            manifest["cn"].update(rows=len(facts), sha256_source_bytes=digest(raw), local_saved_utc=timestamp())
    return {"changedMonths": sorted(changed), "addedFacts": additions,
            "addedDates": len(observations) - len(original),
            "revisedDates": sum(observations[d] != values for d, values in original.items())}


def stage(root, manifest, files, quality):
    identifier = manifest["snapshot_id"]
    destination = snapshot_dir(root, identifier)
    destination.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=destination.parent) as directory:
        candidate = Path(directory) / identifier
        (candidate / "us").mkdir(parents=True)
        for name, data in files.items():
            (candidate / name).write_bytes(data)
        details, report = json_bytes(manifest), json_bytes(quality)
        (candidate / "manifest.json").write_bytes(details)
        (candidate / "quality.json").write_bytes(report)
        version = {"snapshotId": identifier, "validatedAt": manifest["validated_at"],
                   "contentHash": manifest["content_hash"], "manifestSha256": digest(details),
                   "qualitySha256": digest(report)}
        read_snapshot(candidate, version)
        require(not destination.exists(), "Snapshot directory already exists")
        candidate.rename(destination)
        return version


def run(args, index):
    root = args.root
    current = index["current"]
    if args.command == "rollback":
        desired = args.target or index["previous"]
        require(desired and desired != current, "No different snapshot selected")
        manifest, files = load(root, index, desired)
        check(files, manifest)
    else:
        if args.command == "seed" or not current:
            manifest, files = read_snapshot(args.data)
            check(files, manifest)
            require(not current or current == manifest["snapshot_id"], "Use rollback to restore the seed")
        else:
            manifest, files = load(root, index, current)
        changes = import_files(args, manifest, files) if args.command == "import" else {}
        counts = check(files, manifest)
        checksum = content_hash(files)
        existing = next((v for v in index["versions"] if v["contentHash"] == checksum), None)
        if existing:
            desired = existing["snapshotId"]
            load(root, index, desired)
            if desired == current:
                return "unchanged"
        else:
            validated = timestamp()
            unchanged_seed = not current and file_hashes(files) == manifest["file_sha256"]
            desired = manifest["snapshot_id"] if unchanged_seed else "macro-" + checksum[:20]
            manifest.update(snapshot_id=desired, content_hash=checksum, file_sha256=file_hashes(files),
                            parser_version=PARSER, validated_at=validated)
            quality = {"snapshotId": desired, "contentHash": checksum, "validatedAt": validated,
                       "result": "passed", "previous": current, "changes": changes, **counts}
            index["versions"].append(stage(root, manifest, files, quality))
    index.update(previous=current, current=desired)
    atomic(root / "index.json", json_bytes(index))
    return "activated"


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--root", type=Path, default=PROJECT / "public/official")
    cli.add_argument("--archive", type=Path, default=PROJECT / ".handoff/official-inputs")
    cli.add_argument("--data", type=Path, default=PROJECT / "macro-handoff-v2/data")
    commands = cli.add_subparsers(dest="command", required=True)
    commands.add_parser("seed")
    update = commands.add_parser("import")
    update.add_argument("--xml", nargs=2, action="append", default=[], metavar=("PERIOD", "FILE"))
    update.add_argument("--fetch", action="append", default=[], metavar="PERIOD")
    update.add_argument("--reviewed-cn", type=Path, metavar="CSV")
    commands.add_parser("rollback").add_argument("--target")
    args = cli.parse_args()
    root = args.root.resolve()
    root.mkdir(parents=True, exist_ok=True)
    lock = root / ".updating"
    lock.mkdir()  # Concurrent manual commands must not race to replace the same index.
    state, message = "stale", "更新中断，请检查上次通过校验的历史快照。"
    try:
        require(not args.archive.resolve().is_relative_to(root)
                and not args.archive.resolve().is_relative_to(PROJECT / "public"), "Use a private archive")
        index = {"current": None, "previous": None, "versions": []}
        if (root / "index.json").exists():
            index = json.loads(read_bytes(root / "index.json"))
        result = run(args, index)
        print(result, index["current"])
        state, message = "ready", None
    except Exception as error:
        # Local diagnostics may contain private paths. Never serialize them to public status.
        print(type(error).__name__, str(error), file=sys.stderr)
        if (root / "index.json").exists():
            state, message = "stale", "更新失败，保留上次通过校验的历史快照。"
        else:
            state, message = "unavailable", "历史观测暂缺，尚无通过校验的快照。"
        print(state)
    finally:
        try:
            atomic(root / "status.json", json_bytes({"state": state, "checkedAt": timestamp(), "error": message}))
        finally:
            lock.rmdir()
    return 0 if state == "ready" else 1


if __name__ == "__main__":
    sys.exit(main())
