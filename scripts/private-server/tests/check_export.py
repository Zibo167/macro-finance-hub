"""Run after npm run build. Check every exported asset through the actual loopback gateway."""
from contextlib import closing
from http.client import HTTPConnection
import json
from pathlib import Path
import re
import sys
import threading
from unittest.mock import patch
from urllib.parse import quote, unquote_to_bytes

SERVER = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SERVER))
from paths import standalone
from server import PUBLIC_DATASETS, PrivateServer

ROOT = SERVER.parents[1]
OUT = ROOT / "out"
BUILD = ROOT / ".next"
PUBLIC = ROOT / "public"
CONFIG = {"_headers", "official/.gitattributes"}
SHELL = {"private/index.html", "private/index.txt"}
# The route exemption applies only to client identifiers, never to credentials or data.
BANNED = (
    b"sqlite format 3", b"pk\x03\x04", b"choice.sqlite", b"choice_private.zip",
    b"macro-private-v3/", b"macro-private-v3\\", b"macro-v4.1/", b"macro-v4.1\\",
    b"first-use.json", b"activation.json", b"$argon2id$", b"argon2id",
    b"macro_private_sid", b"macro_private_pre", b"macro_private_config_dir", b"macro-finance-private-v3",
    b"scrypt", b"otpauth:", b"totp-step.json", b"totp_secret", b"totpsecret", b"totp_key", b"totpkey",
    b"auth.json", b"private.sha256", b"catalog.csv", b"signals.csv", b"observations.csv", b"overview.csv",
    b"source_publish_date", b"series_id,obs_date", b"series_id,choice_id", b"metric,period,value",
    b"position,market,label,code", b"code,period,obsdate,value", b"watch_latest", b"watch_history",
    "合成发布方".encode(), "合成渠道".encode(), "合成 ".encode(), b"test_other_", b"fixture-",
    "合成月列".encode(), "合成季列".encode(), "合成门禁样本".encode(), "合成差值".encode(),
    "合成样本".encode(), b"private-test-name",
)
CLIENT = (
    b"/api/private", b"x-private-csrf", b"macro-private-v3", b"privateapierror",
    b"privatecontract", b"privateclient", b"lib/private/", b"components/private/", b"csrftoken",
    b"fetchprivate", b"loginprivate", b"logoutprivate", b"getprivatesession", b"checkprivatehealth",
    b"compareprivateseries", b"exportprivatecsv", b"privatetopics", b"toprivateworkbenchsource",
    b"/auth/session", b"/auth/login", b"/auth/logout", b"/auth/activate", b"/auth/change-password",
    b"activateprivate", b"changeprivatepassword", b"activationrequired", b"macro-private-logout-pending",
    b"privatesecuritypanel", b"previouscalendarmonth", b"raw_overlay",
    b"monthly_eom", b"pointintimeready", b"snapshotready", b"authconfigured", b"private-workspace-lock",
)
# Match literal assignments, not password field names or JS schema definitions.
LITERAL = re.compile(
    rb"""(?:password|passwd|passphrase|totp|csrftoken|activationcode|initialpassword|verifier)["']?\s*[:=]\s*["'\x60][^"'\x60]"""
    rb"""|(?:^|[\s?&])(?:password|passwd|passphrase|totp|csrftoken|activationcode|initialpassword)\s*=\s*[a-z0-9_-]{6,}"""
    rb"""|(?:obs_?date|source_?value|previous_?calendar_?month|growthmomentum|latestpercentile)"""
    rb"""["']?\s*:\s*["']?(?:-?\d|null)"""
    rb"""|["'](?:choice_id|series_id|recordtype|previousperiod)["']\s*:\s*["']"""
    rb"""|(?:^|[,{])\s*["']?period["']?\s*:\s*["']\d{4}-(?:\d\d|q[1-4])(?:-\d\d)?["']"""
    rb"""|(?<![a-z0-9])997733(?![a-z0-9])"""
    rb"""|(?:cn|us|gl)_[a-z0-9_]+,\d{4}-(?:\d\d|q[1-4])(?:-\d\d)?,"""
)


def scan(body, *, private_chunk=False):
    content = body.lower().replace(b"\\/", b"/").replace(b'\\"', b'"').replace(b"&quot;", b'"')
    if b"%" in content:
        content = unquote_to_bytes(content).lower()
    if b"\\u" in content or b"\\x" in content:
        content = re.sub(rb"\\(?:u[a-f0-9]{4}|x[a-f0-9]{2})",
                         lambda m: chr(int(m[0][2:], 16)).encode(errors="replace"), content).lower()
    if any(marker in content for marker in BANNED) or LITERAL.search(content):
        raise AssertionError("Private file, credential or observation marker in static output")
    if not private_chunk and any(marker in content for marker in CLIENT):
        raise AssertionError("Private client outside verified private route JS")


def private_chunks(pages, assets):
    """Require positive ownership in Next's manifest and both exported route documents."""
    candidates = {"_next/" + name for name in pages["/private/page"] if name.endswith(".js")}
    for route, names in pages.items():
        if route != "/private/page":
            candidates.difference_update("_next/" + name for name in names)
    for name in SHELL:
        candidates = {chunk for chunk in candidates if chunk.removeprefix("_next/").encode() in assets[name]}
    if not candidates or not candidates <= assets.keys():
        raise AssertionError("Missing private route chunks")
    # Catch unexpected script/preload/RSC references even if the manifest says private-only.
    for name, body in assets.items():
        if name not in SHELL | candidates and name.endswith((".html", ".txt", ".js")):
            content = unquote_to_bytes(body).replace(b"\\/", b"/")
            if b"PrivateWorkspace" in content or any(Path(chunk).name.encode() in content for chunk in candidates):
                raise AssertionError("Private route JS referenced by a public asset")
    return candidates


def site_documents():
    # Next generates 25 App Router pages and two error pages. /500 is build-only.
    articles = {p.relative_to(ROOT / "content").with_suffix("").as_posix()
                for p in (ROOT / "content").glob("*/*.mdx")}
    if len(articles) != 18:
        raise AssertionError("Unexpected knowledge inventory")
    routes = {"", "knowledge", "sandbox", "data", "workbench", "private"} | {"knowledge/" + a for a in articles}
    app = BUILD / "server" / "app"
    errors = BUILD / "server" / "pages"
    for path in (errors / "404.html", errors / "500.html", app / "_not-found.html"):
        if not path.stat().st_size:
            raise AssertionError("Empty Next error page")
        scan(path.read_bytes())
    docs = {"404.html": errors / "404.html", "404/index.html": app / "_not-found.html"}
    for route in routes:
        folder = route + "/" if route else ""
        docs[folder + "index.html"] = app / ((route or "index") + ".html")
        docs[folder + "index.txt"] = app / ((route or "index") + ".rsc")
    return docs, len(routes) + 3


def exported_assets():
    docs, total = site_documents()
    official = {p.relative_to(PUBLIC).as_posix() for p in (PUBLIC / "official").rglob("*") if p.is_file()}
    if len(official) != 9:
        raise AssertionError("Unexpected official asset inventory")
    sources = {name: PUBLIC / name for name in PUBLIC_DATASETS | official | CONFIG | {"workers/pyodide-worker.js"}}
    sources.update(docs)
    sources.update({"_next/" + p.relative_to(BUILD).as_posix(): p
                    for p in (BUILD / "static").rglob("*") if p.is_file()})
    files = {}
    for path in OUT.rglob("*"):
        if path.resolve() != path:
            raise AssertionError("Unexpected link in export")
        if path.is_dir():
            continue
        name = path.relative_to(OUT).as_posix()
        if (name not in sources or not standalone(path) or
                path.suffix.lower() in {".db", ".sqlite", ".sqlite3", ".zip"}):
            raise AssertionError("Unexpected file in export")
        files[name] = path.read_bytes()
    if files.keys() != sources.keys():
        raise AssertionError("Incomplete static export")
    pages = json.loads((BUILD / "app-build-manifest.json").read_bytes())["pages"]
    private = private_chunks(pages, files)
    for name, body in files.items():
        scan(name.encode() + b"\n" + body, private_chunk=name in private)
        if not body or body != sources[name].read_bytes():
            raise AssertionError("Export differs from build or public source")
    return files, private, total, len(official)


def check_export():
    served = 0
    with patch("sqlite3.connect") as connect, PrivateServer(None, static_dir=OUT) as service:
        files, private, total, official = exported_assets()
        thread = threading.Thread(target=service.serve_forever, args=(.03,), daemon=True)
        thread.start()
        try:
            for relative, body in files.items():
                if relative in CONFIG:
                    continue
                url = "/" + quote(relative.removesuffix("index.html"))
                with closing(HTTPConnection(*service.server_address, timeout=10)) as client:
                    client.request("GET", url)
                    response = client.getresponse()
                    if (response.status != 200 or body != response.read() or
                            "no-store" not in response.getheader("Cache-Control", "")):
                        raise AssertionError("Unexpected gateway response")
                    served += 1
        finally:
            service.shutdown()
            thread.join()
        connect.assert_not_called()
    expected = len(files) - len(CONFIG)
    if served != expected or total != 27:
        raise AssertionError("Incomplete export")
    print(f"build_pages={total}/27 exported_html={sum(name.endswith('.html') for name in files)} "
          f"scanned={len(files)} served={served}/{expected} (100%) private_only_js={len(private)} "
          f"public_client_hits=0 official_byte_matches={official}/9 sqlite_opens=0")


if __name__ == "__main__":
    check_export()
