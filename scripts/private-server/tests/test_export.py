"""Negative isolation cases, independent of an existing Next build."""
import secrets
import unittest

from check_export import SHELL, private_chunks, scan


class ExportTests(unittest.TestCase):
    def test_only_manifest_and_route_owned_js_can_use_private_client(self):
        entry = "static/chunks/app/private/page-a.js"
        shared = "static/chunks/shared.js"
        pages = {"/private/page": [entry, shared], "/layout": [shared]}
        assets = {name: (entry + " " + shared).encode() for name in SHELL}
        assets.update({"_next/" + entry: b"X-Private-CSRF", "_next/" + shared: b""})
        owned = private_chunks(pages, assets)
        self.assertEqual(owned, {"_next/" + entry})
        for body in (b"X-Private-CSRF", b"/api/private", rb"\/api\/private\/series",
                     rb"\x2Fapi\x2Fprivate", b"private-workspace-lock",
                     b"%2Fapi%2Fprivate", b"PrivateApiError", b"src/lib/private/client"):
            scan(body, private_chunk=True)
            with self.assertRaises(AssertionError):
                scan(body)
        # A public preload or RSC import invalidates exclusive ownership.
        for public in ("index.html", "knowledge/index.txt", "_next/" + shared):
            with self.assertRaises(AssertionError):
                private_chunks(pages, {**assets, public: entry.encode()})
        with self.assertRaises(AssertionError):
            private_chunks(pages, {**assets, "private/index.txt": b""})
        with self.assertRaises(AssertionError):
            private_chunks({**pages, "/data/page": [entry]}, assets)

    def test_private_js_never_exempts_data_or_credentials(self):
        secret = secrets.token_hex(20).encode()
        for body in (b"SQLite format 3\x00", b"macro_private_sid", b"macro_private_pre",
                     b"MACRO_PRIVATE_CONFIG_DIR", b"totp-step.json", b"macro-private-v3/",
                     b"choice.sqlite3", b"choice_private.zip", b"series_id,obs_date,period,value",
                     b"# macro-finance-private-v3", "合成渠道".encode(), b"997733,",
                     b'{"previousCalendarMonth":0}', rb'{\"obsDate\":\"2000-01-01\"}',
                     b'{period:"2000-Q1",value:0}', "合成门禁样本".encode(), b"fixture-0",
                     b"PASSWORD=" + secret, b'password:"' + secret + b'"', b'"totp":"' + secret + b'"',
                     b'"scrypt":"' + secret + b'"', b'"csrfToken":"' + secret + b'"'):
            with self.assertRaises(AssertionError):
                scan(body, private_chunk=True)
        scan(b'type:"password",body:{password:p,totp:t}', private_chunk=True)
