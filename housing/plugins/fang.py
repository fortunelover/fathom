# -*- coding: utf-8 -*-
"""房天下插件 —— 2026-11-08 实测：
- sz.esf.fang.com 根页 200 直出，且内嵌 schema.org JSON-LD（seo-itemlist-schema）
  → 结构化数据白给：name/description(小区 户型 面积 朝向 楼层)/总价(万)/单价(元㎡)
- 深圳在售 166,209 套；详情 URL /chushou/3_512284372.htm
- JSON-LD 不含行政区 → district 留空，靠小区实体归一（M2）补
"""
import json
import re

from core.db import upsert_listing
from core.registry import PluginBase
from core.session import PoliteSession


class FangPlugin(PluginBase):
    SOURCE = "fang"
    CAPABILITIES = frozenset({"list"})
    CHANNELS = frozenset({"sell"})
    NEEDS = frozenset({"http"})

    def list_url(self, cfg, district=None, page=1):
        # 区级路径未探明，先全城 pg1（切片策略与贝壳同款：多筛选组合各取 pg1）
        return cfg["base"].rstrip("/") + "/"

    def parse_list_html(self, html, url=""):
        m = re.search(r'seo-itemlist-schema">(\{.*?\})</script>', html, re.S)
        if not m:
            return []
        data = json.loads(m.group(1))
        recs = []
        for el in data.get("itemListElement", []):
            item = el.get("item") or {}
            offers = item.get("offers") or {}
            u = item.get("url") or ""
            um = re.search(r"/(\d+)_(\d+)\.htm", u)
            if not um:
                continue
            rec = {"source": self.SOURCE, "source_listing_id": um.group(2),
                   "url": u, "title": (item.get("name") or "").strip()}

            # description: "招商玺家园 5室2厅 425㎡ 南向 低层（共38层）"；楼层有低/中/高/底/顶变体
            dm = re.match(r"(.+?) (\d+室\d+厅) ([\d.]+)㎡ (\S+?) ([低中高底顶])层[（(]共(\d+)层[)）]",
                          item.get("description") or "")
            if dm:
                rec["community_name"] = dm.group(1)
                rec["layout"] = dm.group(2)
                rec["area_sqm"] = float(dm.group(3))
                rec["orientation"] = dm.group(4).rstrip("向")
                rec["floor_desc"] = f"{dm.group(5)}层(共{dm.group(6)}层)"

            if offers.get("price") is not None:
                rec["total_price_wan"] = float(offers["price"])
            if offers.get("unitPrice") is not None:
                rec["unit_price"] = float(offers["unitPrice"])

            recs.append(rec)
        return recs

    def fetch_list(self, conn, cfg, district=None, page=1):
        s = PoliteSession(self.SOURCE, cfg)
        url = self.list_url(cfg, district, page)
        name = f"{district or 'all'}-pg{page}"
        html = s.get(url, referer=cfg["base"], kind="list", name=name)
        s.save_raw("list", name, html, url, conn=conn)
        recs = self.parse_list_html(html, url)
        counts = {"new": 0, "price": 0, "same": 0}
        for rec in recs:
            _, kind = upsert_listing(conn, rec)
            counts[kind] += 1
        conn.commit()
        return len(recs), counts
