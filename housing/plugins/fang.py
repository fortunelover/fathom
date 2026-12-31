# -*- coding: utf-8 -*-
"""房天下插件 —— 2026-11-08 实测：
- sz.esf.fang.com 根页 200 直出，且内嵌 schema.org JSON-LD（seo-itemlist-schema）
  → 结构化数据白给：name/description(小区 户型 面积 朝向 楼层)/总价(万)/单价(元㎡)
- 深圳在售 166,209 套；详情 URL /chushou/3_512284372.htm
- JSON-LD 不含行政区 → district 留空，靠小区实体归一（M2）补
"""
import json
import re
from urllib.parse import quote

from core.crawl import fetch_pages
from core.registry import PluginBase
from core.session import PoliteSession


class FangPlugin(PluginBase):
    SOURCE = "fang"
    CAPABILITIES = frozenset({"list"})
    CHANNELS = frozenset({"sell"})
    NEEDS = frozenset({"http"})

    def list_url(self, cfg, district=None, page=1, keyword=None):
        base = cfg["base"].rstrip("/")
        if district and not re.fullmatch(r"a[0-9]+(?:-b[0-9]+)?", district):
            raise ValueError("房天下区域格式为 a013080（区）或 a013080-b0351（商圈）")
        prefix = "/house" + ("-" + district if district else "") + "/"
        parts = [f"i3{page}"] if page > 1 else []
        if keyword is not None:
            if district or not re.fullmatch(r"[\u4e00-\u9fffA-Za-z0-9 ·（）()\-]{2,40}", keyword.strip()):
                raise ValueError("房天下小区切片请单独指定小区名称")
            parts.append("kw" + quote(keyword.strip()))
        if not parts:
            return base + (prefix if district else "/")
        return base + prefix + "-".join(parts) + "/"

    def parse_list_html(self, html, url=""):
        m = re.search(r'seo-itemlist-schema"[^>]*>\s*(\{.*?\})\s*</script>', html, re.S)
        if not m:
            return []
        data = json.loads(m.group(1))
        recs = []
        for el in data.get("itemListElement", []):
            item = el.get("item") or {}
            offers = item.get("offers") or {}
            u = item.get("url") or ""
            um = re.fullmatch(r"https?://sz\.esf\.fang\.com/chushou/(\d+)_(\d+)\.htm", u)
            if not um:
                continue
            rec = {"source": self.SOURCE, "source_listing_id": um.group(2),
                   "url": u, "title": (item.get("name") or "").strip()}

            props = {
                str(p.get("name", "")).strip(): str(p.get("value", "")).strip()
                for p in (item.get("additionalProperty") or [])
                if p and p.get("name") and p.get("value") is not None
            }
            if props.get("小区"):
                rec["community_name"] = props["小区"]
            if props.get("户型"):
                rec["layout"] = props["户型"]
            if props.get("面积"):
                am = re.search(r"([\d.]+)", props["面积"])
                if am:
                    rec["area_sqm"] = float(am.group(1))
            if props.get("朝向"):
                rec["orientation"] = props["朝向"].rstrip("向")
            if props.get("楼层"):
                rec["floor_desc"] = props["楼层"].replace("（", "(").replace("）", ")")
            if props.get("建筑年代"):
                rec["build_year"] = props["建筑年代"].rstrip("年").strip()
            if props.get("附近地铁"):
                rec["tags"] = props["附近地铁"]

            # description: "招商玺家园 5室2厅 425㎡ 南向 低层（共38层）"；楼层有低/中/高/底/顶变体
            dm = re.match(r"(.+?) (\d+室\d+厅\d*卫?) ([\d.]+)㎡ (\S+?) ([低中高底顶])层[（(]共(\d+)层[)）]",
                          item.get("description") or "")
            if dm:
                rec.setdefault("community_name", dm.group(1))
                rec.setdefault("layout", dm.group(2))
                rec.setdefault("area_sqm", float(dm.group(3)))
                rec.setdefault("orientation", dm.group(4).rstrip("向"))
                rec.setdefault("floor_desc", f"{dm.group(5)}层(共{dm.group(6)}层)")

            if offers.get("price") is not None:
                rec["total_price_wan"] = float(offers["price"])
            if offers.get("unitPrice") is not None:
                rec["unit_price"] = float(offers["unitPrice"])

            recs.append(rec)
        return recs

    @staticmethod
    def parse_detail_coords(html):
        """详情页坐标（2026-11-08 实测白给）：高精度程序坐标对，如
        22.642791748046875 / 113.84734344482422——按数值域判 lat(22-25)/lng(113-115)。
        房天下配百度地图，疑似 BD09，渲染层负责转 GCJ02。"""
        nums = re.findall(r"(\d{2,3}\.\d{8,})", html)
        lat = lng = None
        for n in nums:
            v = float(n)
            if 21.5 <= v <= 25.5 and lat is None:
                lat = v
            elif 112.5 <= v <= 115.5 and lng is None:
                lng = v
        return (lat, lng) if lat and lng else None

    def fetch_detail_coords(self, cfg, url, name, conn):
        """抓一个详情页提取坐标，listing 行 + community_coords 缓存（跨源借用）双写"""
        from core.db import now_iso
        s = PoliteSession(self.SOURCE, cfg)
        html = s.get(url, referer=cfg["base"], kind="detail", name=re.sub(r"\D", "", url)[-12:])
        got = self.parse_detail_coords(html)
        if not got:
            return None
        lat, lng = got
        conn.execute("UPDATE listing SET lat=?, lng=? WHERE source=? AND url=?",
                     (lat, lng, self.SOURCE, url))
        if name:
            conn.execute(
                "INSERT INTO community_coords(name,lat,lng,coord_sys,source,updated_at) "
                "VALUES(?,?,?,?,?,?) ON CONFLICT(name) DO UPDATE SET "
                "lat=excluded.lat, lng=excluded.lng, source=excluded.source, updated_at=excluded.updated_at",
                (name.strip(), lat, lng, "bd09?", self.SOURCE, now_iso()))
        conn.commit()
        return (lat, lng)

    def fetch_list(self, conn, cfg, district=None, page=1, keyword=None, **options):
        return fetch_pages(self, conn, cfg, district, page, keyword=keyword, **options)
