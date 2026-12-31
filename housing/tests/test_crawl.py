"""全部用内存库、最小页面和模拟响应，不联网，不修改本机数据目录。"""
import json
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from core.crawl import fetch_all, slices
from core.db import SCHEMA
from core.session import CaptchaHit, PoliteSession
from plugins.beike import BeikePlugin
from plugins.fang import FangPlugin
from plugins.leyoujia import LeyoujiaPlugin

LYJ = {"base": "https://shenzhen.leyoujia.com", "enabled": True}
FANG = {"base": "https://sz.esf.fang.com", "enabled": True}
PAGE = LYJ["base"] + "/xq/detail/esf/38549/"
COMMUNITY = """
<div class="list-box"><ul><li><p class="tit">
<a href="/esf/detail/ABC01" title="近地铁三房两厅">房源</a></p>
<p class="attr">示例花园 | 建筑面积89㎡</p>
<p class="attr">西南 | 精装</p><p class="attr">龙华-上塘 | 2019年建成</p>
<span class="salePrice">450</span>单价50562元</li></ul></div>
<a href="/xq/detail/esf/38549/n2/" title="2">下一页 </a>
"""


def fang_page(ids, href=None, price=350, unit=35000):
    items = [{"item": {"name": "例", "url": FANG["base"] + f"/chushou/3_{n}.htm",
                       "additionalProperty": [{"name": "小区", "value": "例苑"}],
                       "offers": {"price": price, "unitPrice": unit}}} for n in ids]
    body = json.dumps({"itemListElement": items}, ensure_ascii=False)
    link = f'<a href="{href}">下一页</a>' if href else ""
    return f'<script id="seo-itemlist-schema">{body}</script>{link}'


class CrawlTest(unittest.TestCase):
    def setUp(self):
        self.mock_session = patch("core.crawl.PoliteSession").start()
        self.addCleanup(patch.stopall)
        self.get = self.mock_session.return_value.get
        self.fang = FangPlugin()
        self.lyj = LeyoujiaPlugin()

    def test_real_urls(self):
        self.assertEqual(self.lyj.list_url(LYJ, page=2), LYJ["base"] + "/esf/n2/")
        self.assertEqual(self.lyj.list_url(LYJ, keyword=38549, page=2), PAGE + "n2/")
        self.assertEqual(self.lyj.list_url(LYJ, "a3q14"), LYJ["base"] + "/esf/a3q14/")
        self.assertEqual(self.fang.list_url(FANG, "a013080"), FANG["base"] + "/house-a013080/")
        self.assertEqual(self.fang.list_url(FANG, page=2), FANG["base"] + "/house/i32/")
        self.assertEqual(self.fang.list_url(FANG, "a013080-b0351", 2), FANG["base"] + "/house-a013080-b0351/i32/")
        self.assertEqual(BeikePlugin().list_url({"base": "https://sz.ke.com"}, "nanshanqu", 2),
                         "https://sz.ke.com/ershoufang/nanshanqu/pg2")
        with self.assertRaises(ValueError):
            self.lyj.list_url(LYJ, keyword="1/../../")
        with self.assertRaises(ValueError):
            self.fang.list_url(FANG, "a7", keyword="花园")
        with self.assertRaises(ValueError):
            self.fang.fetch_list(None, FANG, max_pages=101)
        self.mock_session.assert_not_called()

    def test_beike_pager(self):
        pager = """<div page-url="/ershoufang/pg{page}"page-data='{"totalPage":2,"curPage":1}'></div>"""
        self.assertEqual(BeikePlugin.next_page_link(pager, 1), "/ershoufang/pg2")
        self.assertIsNone(BeikePlugin.next_page_link(pager, 2))
        self.assertIsNone(BeikePlugin.next_page_link(pager.replace('"totalPage":2', '"totalPage":1'), 1))
        self.assertIsNone(BeikePlugin.next_page_link(pager.replace("curPage", "invalid"), 1))

    def test_slices(self):
        self.assertEqual(list(slices({})), [{"district": None}])
        self.assertEqual(list(slices({"districts": [None, "a3", "a3"], "bizcircles": ["a3q14"],
                                      "communities": ["38549", 38549]})),
                         [{"district": None}, {"district": "a3"}, {"district": "a3q14"}, {"keyword": "38549"}])
        self.assertEqual(list(slices({"communities": ["38549"]})), [{"keyword": "38549"}])

    def test_community_pages_and_recommendations(self):
        self.get.side_effect = [COMMUNITY + COMMUNITY.replace("ABC01", "other"),
                                COMMUNITY.replace("ABC01", "ABC02")]
        export = []
        n, _ = self.lyj.fetch_list(None, LYJ, keyword="38549", max_pages=3, export=export)
        self.assertEqual(n, 2)
        self.assertEqual([r["source_listing_id"] for r in export], ["ABC01", "ABC02"])
        self.assertEqual([r["source_page"] for r in export], [PAGE, PAGE + "n2/"])
        self.assertEqual(export[0]["source_community_id"], "38549")
        self.assertEqual(export[0]["district"], "龙华区")
        self.assertEqual(export[0]["bizcircle"], "上塘")
        self.assertEqual(export[0]["layout"], "3室2厅")
        self.assertEqual(export[0]["area_sqm"], 89)
        self.assertEqual(export[0]["unit_price"], 50562)
        self.assertEqual(self.get.call_count, 2)

    def test_cross_slice_dedupe_and_rotating_recommendations(self):
        self.get.side_effect = [fang_page(range(10), "/house/i32/"), fang_page(range(1, 11), "/house/i33/"),
                                fang_page([1, 2, 11, 11])]
        export = []
        cfg = {"sources": {"fang": dict(FANG, districts=[None, "a013080"], max_pages=3)}}
        with patch("core.crawl.connect", side_effect=AssertionError):
            totals = fetch_all(cfg, log=lambda msg: None, export=export)
        self.assertEqual(totals["errors"], 0)
        self.assertEqual(totals["rows"], 11)
        self.assertEqual([r["source_listing_id"] for r in export], [str(n) for n in range(10)] + ["11"])
        self.assertEqual(self.get.call_count, 3)
        self.assertEqual(self.get.call_args.args[0], FANG["base"] + "/house-a013080/")

    def test_halt_on_missing_page_empty_and_untrusted_links(self):
        for page in (fang_page([1]), fang_page([1], "https://other.example/house/i32/"),
                     fang_page([1], "/house-a087/i32/"), fang_page([], "/house/i32/"),
                     fang_page([1], "/house/i32/", unit=None)):
            self.get.reset_mock()
            self.get.return_value = page
            self.fang.fetch_list(None, FANG, export=[], max_pages=3)
            self.assertEqual(self.get.call_count, 1)

    def test_per_source_cooldown_preserves_partial_progress(self):
        self.get.side_effect = [fang_page([1], "/house/i32/"), CaptchaHit("302"), COMMUNITY]
        cfg = {"sources": {"fang": dict(FANG, max_pages=2, districts=[None, "a087"]),
                           "leyoujia": dict(LYJ, communities=[38549])}}
        export = []
        totals = fetch_all(cfg, log=lambda msg: None, export=export)
        self.assertEqual(totals["errors"], 1)
        self.assertEqual(totals["rows"], 2)
        self.assertEqual([r["source"] for r in export], ["fang", "leyoujia"])
        self.assertEqual(self.get.call_count, 3)

    def test_new_same_and_price_log(self):
        db = sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        db.row_factory = sqlite3.Row
        db.executescript(SCHEMA)
        self.get.side_effect = [fang_page([1, 1]), fang_page([1]), fang_page([1], price=320, unit=32000)]
        for status in ("new", "same", "price"):
            n, counts = self.fang.fetch_list(db, FANG)
            self.assertEqual(n, 1)
            self.assertEqual(counts[status], 1)
            self.assertEqual(sum(counts.values()), 1)
        self.assertEqual([r[0] for r in db.execute("SELECT total_price_wan FROM price_log ORDER BY id")], [350, 320])

    @patch("core.session._save_state")
    @patch("core.session.time.sleep")
    def test_access_gate_and_minimum_interval(self, sleep, save):
        session = PoliteSession.__new__(PoliteSession)
        session.source = "leyoujia"
        session.min_i, session.max_i, session.cooldown_min = 40, 90, 180
        session.s = Mock()
        session.save_raw = Mock()
        for code, text in ((302, ""), (403, ""), (429, ""), (200, "<title>登录-乐有家</title>"),
                           (200, "<title>安全验证</title>"), (200, "captcha")):
            session.state = {"last_hit": {"leyoujia_req_ts": 998}}
            session.s.get.return_value = Mock(status_code=code, text=text, url=PAGE, history=[], encoding="utf8")
            sleep.reset_mock()
            with patch("core.session.time.time", return_value=1000), self.assertRaises(CaptchaHit):
                session.get(PAGE, kind="list")
            self.assertFalse(session.s.get.call_args.kwargs["allow_redirects"])
            self.assertEqual(session.state["cooldown"]["leyoujia"], 11800)
            self.assertGreaterEqual(sleep.call_args_list[0].args[0], 38)
            self.assertEqual(session.state["last_hit"]["leyoujia_req_ts"], 1000)
            session.save_raw.assert_not_called()
        with patch("core.session._load_state", return_value=session.state), \
                patch("core.session.time.time", return_value=1001), self.assertRaises(CaptchaHit):
            PoliteSession("leyoujia", LYJ)

    def test_offline_cli_export(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "archive.html"
            out = Path(tmp) / "listings.json"
            path.write_text(COMMUNITY, encoding="utf8")
            cmd = [sys.executable, "-X", "utf8", str(ROOT / "run.py"), "parse-file", str(path),
                   "--source", "leyoujia", "--output", str(out)]
            self.assertNotEqual(subprocess.run(cmd, capture_output=True).returncode, 0)
            self.assertFalse(out.exists())
            cmd.extend(["--url", PAGE])
            res = subprocess.run(cmd, capture_output=True)
            self.assertEqual(res.returncode, 0, res.stderr)
            rows = json.loads(out.read_text(encoding="utf8"))
            self.assertEqual(rows[0]["source_page"], PAGE)
            self.assertIn("/esf/detail/ABC01", rows[0]["url"])
            self.assertEqual(rows[0]["first_seen"], rows[0]["last_seen"])
            self.assertTrue(rows[0]["last_seen"].endswith("+08:00"))
            self.assertNotEqual(subprocess.run(cmd, capture_output=True).returncode, 0)


if __name__ == "__main__":
    unittest.main()
