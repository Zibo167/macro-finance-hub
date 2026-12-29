"""Strict readers and decimal checks for locally reviewed Treasury and PBOC inputs."""
import csv
import io
import re
import urllib.request
from datetime import date, datetime, timezone
from decimal import Decimal, ROUND_HALF_UP
from hashlib import sha256
from itertools import groupby
from pathlib import Path
from urllib.parse import urlsplit
from xml.etree import ElementTree as ET

MAX_BYTES = 12_000_000
BASE = "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/pages/xml"
FEED = "daily_treasury_yield_curve"
ATOM = "{http://www.w3.org/2005/Atom}"
NULL_ATTR = "{http://schemas.microsoft.com/ado/2007/08/dataservices/metadata}null"
CN_HOSTS = {"www.pbc.gov.cn", "jrb.ningbo.gov.cn", "jrj.sh.gov.cn", "m.thepaper.cn", "finance.cnr.cn"}
CN_FIELDS = "period,series_id,definition,vintage,public_by_cn_eod,value_pct,source_url,date_evidence_url,reviewed_on"
DAILY = "date,ust_2y_pct,ust_10y_pct,ust_10y_minus_2y_bp"
MONTHLY = "date,ust_2y_eom_pct,ust_10y_eom_pct,spread_eom_bp,spread_mean_bp,valid_pairs"
COVERAGE = "month,last_paired_date,raw_rows,valid_pairs,status"
FILES = ("cn_vintages.csv", "us/ust_daily.csv", "us/ust_monthly.csv", "us/ust_coverage.csv")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(data):
    return sha256(data).hexdigest()


def timestamp():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def read_bytes(path):
    with Path(path).open("rb") as stream:
        data = stream.read(MAX_BYTES + 1)
    require(0 < len(data) <= MAX_BYTES, "Empty or oversized file")
    return data


def iso_date(value):
    result = date.fromisoformat(value)
    require(result.isoformat() == value, "Invalid ISO date")
    return result


def utc_instant(value):
    require(re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z", value),
            "Expected UTC timestamp")
    datetime.fromisoformat(value[:-1])


def number(value, nullable=True):
    value = value.strip()
    if nullable and value.upper() in {"", "N/A", "NA", "NULL", "."}:
        return None
    # Browser and Python share the same six-decimal quoted scale. Reject unsupported
    # precision at ingestion instead of rounding a source or emitting scientific notation.
    require(re.fullmatch(r"-?[0-9]{1,5}(?:\.[0-9]{1,6})?", value), "Invalid percentage")
    return Decimal(value)


def period_months(period):
    require(re.fullmatch(r"[1-9][0-9]{3}(?:0[1-9]|1[0-2])?", period), "Expected YYYY or YYYYMM")
    if len(period) == 6:
        return [period[:4] + "-" + period[4:]]
    return [f"{period}-{month:02}" for month in range(1, 13)]


def source_url(period):
    period_months(period)
    key = "field_tdr_date_value" + ("_month" if len(period) == 6 else "")
    return f"{BASE}?data={FEED}&{key}={period}"


class RejectRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise ValueError("Treasury redirect refused")


def fetch(period):
    url = source_url(period)
    with urllib.request.build_opener(RejectRedirect).open(url, timeout=15) as response:
        require(response.status == 200 and response.url == url, "Unexpected Treasury response")
        require(response.headers.get_content_type() in {"application/atom+xml", "application/xml", "text/xml"},
                "Expected XML response")
        return response.read(MAX_BYTES + 1)


def parse_xml(data, period):
    months = period_months(period)
    require(0 < len(data) <= MAX_BYTES, "Empty or oversized XML")
    text = data.decode("utf-8-sig")
    require("\0" not in text and not re.search(r"<!\s*(?:DOCTYPE|ENTITY)", text, re.I), "Unsafe XML")
    root = ET.fromstring(text)
    require(root.tag in {"feed", ATOM + "feed"}
            and root.findtext("{*}title") == "DailyTreasuryYieldCurveRateData", "Unexpected XML feed")
    require(root.get("{http://www.w3.org/XML/1998/namespace}base", BASE) == BASE, "Invalid Treasury URL")
    require(root.findtext("{*}id", BASE + "-item?data=" + FEED) == BASE + "-item?data=" + FEED,
            "Invalid Treasury feed ID")
    for link in root.findall("{*}link"):
        require("next" not in link.get("rel", "").lower().split(), "Paged XML feed")
    updated = root.findtext("{*}updated", "")
    utc_instant(updated)
    observations = {}
    for entry in root.findall("{*}entry"):
        props = entry.findall("{*}content/{*}properties")
        require(len(props) == 1, "Expected one content/properties")

        def field(key):
            nodes = props[0].findall("{*}" + key)
            require(len(nodes) == 1 and not len(nodes[0]), "Missing or duplicate XML field " + key)
            null = nodes[0].get(NULL_ATTR, "false")
            require(null in {"false", "true", "1", "0"}, "Malformed XML null")
            return "" if null in {"true", "1"} else (nodes[0].text or "").strip()

        raw = field("NEW_DATE")
        require(re.fullmatch(r"\d{4}-\d{2}-\d{2}(?:T00:00:00(?:\.0+)?(?:Z|[+-]\d{2}:\d{2})?)?", raw),
                "Malformed NEW_DATE")
        day = raw[:10]  # Observations are calendar labels, independent of timezone.
        require(day[:7] in months and iso_date(day).weekday() < 5, "Out-of-period or weekend observation")
        require(day not in observations, "Duplicate Treasury date " + day)
        observations[day] = number(field("BC_2YEAR")), number(field("BC_10YEAR"))
    require({d[:7] for d in observations} == set(months), "Empty or missing Treasury month")
    return observations, {
        "url": source_url(period), "feed_updated": updated, "local_saved_utc": timestamp(),
        "sha256_source_bytes": digest(data), "first": min(observations), "last": max(observations),
        "count": len(observations), "periods": months,
    }


def records(data, header):
    reader = csv.reader(io.StringIO(data.decode("utf-8-sig"), newline=""), strict=True)
    fields = header.split(",")
    require(next(reader, None) == fields, "Invalid CSV fields")
    for row in reader:
        require(len(row) == len(fields), "Invalid CSV width")
        yield row


def read_cn(data):
    facts = {}
    releases = set()
    for row in records(data, CN_FIELDS):
        month, series, definition, vintage, available_by, value, source, evidence, reviewed = row
        iso_date(month + "-01")
        require((series == "cn_m1_yoy" and definition in {"legacy", "m1_2025"})
                or (series == "cn_m2_yoy" and definition == "standard"), "Invalid monetary definition")
        require(re.fullmatch(r"[A-Za-z0-9_-]{1,64}", vintage), "Missing or invalid vintage")
        require(iso_date(available_by) <= iso_date(reviewed) and month < available_by[:7],
                "Invalid Beijing availability or review date")
        number(value, nullable=False)
        for url in (source, evidence):
            parts = urlsplit(url)
            require(parts.scheme == "https" and parts.netloc in CN_HOSTS and parts.path.startswith("/")
                    and not re.search(r"[\s\\\x00-\x1f]", url), "Unreviewed Chinese source URL")
        key = (month, series, definition)
        require(key + (vintage,) not in facts and key + (available_by,) not in releases,
                "Duplicate or ambiguous vintage")
        facts[key + (vintage,)] = row
        releases.add(key + (available_by,))
    require(facts, "Empty monetary CSV")
    return facts


def read_daily(data):
    observations = {}
    for day, short, long, spread in records(data, DAILY):
        require(day not in observations and iso_date(day).weekday() < 5, "Duplicate or weekend date")
        a, b = number(short), number(long)
        expected = None if a is None or b is None else (b - a) * 100
        require(number(spread) == expected, "Incorrect daily spread " + day)
        observations[day] = (a, b)
    require(observations, "No observations")
    return observations


def encode_csv(header, rows):
    stream = io.StringIO(newline="")
    writer = csv.writer(stream)
    writer.writerow(header.split(","))
    writer.writerows(rows)
    return stream.getvalue().encode()


def treasury_files(observations):
    """Compute spreads on paired dates only. Do not generate a calendar or fill a leg."""
    daily, monthly, coverage = [], [], []
    for day, (a, b) in sorted(observations.items()):
        daily.append((day, a, b, None if a is None or b is None else (b - a) * 100))
    for month, group in groupby(daily, lambda row: row[0][:7]):
        rows = list(group)
        paired = [r for r in rows if r[3] is not None]
        if paired:
            last, a, b, eom = paired[-1]
            avg = (sum(r[3] for r in paired) / len(paired)).quantize(Decimal("0.000001"), ROUND_HALF_UP)
        else:
            last = a = b = eom = avg = None
        status = "no_pair" if not paired else (
            "missing_leg" if len(rows) != len(paired) else "all_supplied_rows_paired")
        monthly.append((month, a, b, eom, avg, len(paired)))
        coverage.append((month, last, len(rows), len(paired), status))
    return {
        FILES[1]: encode_csv(DAILY, daily),
        FILES[2]: encode_csv(MONTHLY, monthly),
        FILES[3]: encode_csv(COVERAGE, coverage),
    }, coverage
