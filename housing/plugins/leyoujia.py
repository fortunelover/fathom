# -*- coding: utf-8 -*-
"""乐有家插件 —— 2026-11-08 实测：
- 裸 curl 403，**全套浏览器头（Sec-Fetch 系）直接放行**——钥匙在 core/session 通用层
- /esf/ 列表服务端直出，字段比贝壳还富：近期降价提示 / 地铁距离 / 满五唯一 / 小区 id
- 区级路径 /esf/a3/ 式（a3=南山）；商圈路径 /esf/a3q14/
"""
import re

from core.db import upsert_listing
from core.registry import PluginBase
from core.session import PoliteSession

BASE = "https://shenzhen.leyoujia.com"


class LeyoujiaPlugin(PluginBase):
    SOURCE = "leyoujia"
    CAPABILITIES = frozenset({"list", "community"})
    CHANNELS = frozenset({"sell"})
    NEEDS = frozenset({"http"})

    def list_url(self, cfg, district=None, page=1):
        path = "/esf/" + (district + "/" if district else "")
        if page > 1:
            path += f"pg{page}/"  # 翻页式未实测，实抓走 pg1×筛选切片
        return (cfg.get("base") or BASE).rstrip("/") + path

    def parse_list_html(self, html, url=""):
        recs = []
        for chunk in html.split('<p class="tit">')[1:]:
            chunk = chunk[:4000]  # 单条边界保险

            m = re.search(r'href="/esf/detail/([A-Za-z0-9]+)".{0,400}?title="([^"]+)"', chunk, re.S)
            if not m:
                continue
            rec = {"source": self.SOURCE, "source_listing_id": m.group(1),
                   "url": f"{BASE}/esf/detail/{m.group(1)}", "title": m.group(2).strip()}

            lm = re.search(r"(\d+室\d+厅\d*卫?)", chunk)
            if lm:
                rec["layout"] = lm.group(1)
            om = re.search(r"朝([东北南西]{1,4})[<\s]", chunk)
            if om:
                rec["orientation"] = om.group(1)
            am = re.search(r"建筑面积([\d.]+)㎡", chunk)
            if am:
                rec["area_sqm"] = float(am.group(1))
            dm = re.search(r">(精装|简装|毛坯|豪装|中装|清水)<", chunk)
            if dm:
                rec["decoration"] = dm.group(1)
            fm = re.search(r"((?:低|中|高)楼层\s*[（(]共\d+层[)）])", chunk)
            if fm:
                rec["floor_desc"] = re.sub(r"\s+", "", fm.group(1))
            ym = re.search(r"(\d{4})年建成", chunk)
            if ym:
                rec["build_year"] = ym.group(1)

            # 小区 + 区 + 商圈（title="南山二手房" / "前海南二手房"）
            cm = re.search(r'/xq/detail/(\d+)"[^>]*>([^<]+)<', chunk)
            if cm:
                rec["source_community_id"] = cm.group(1)
                rec["community_name"] = cm.group(2).strip()
            gm = re.search(r'title="([^"]{1,4}?)二手房">[^<]+</a>-\s*<a[^>]*title="([^"]*?)二手房"', chunk)
            if gm:
                d = gm.group(1)
                rec["district"] = d if d.endswith("区") else d + "区"
                rec["bizcircle"] = gm.group(2)

            sp = re.search(r'class="salePrice">([\d.]+)<', chunk)
            if sp:
                rec["total_price_wan"] = float(sp.group(1))
            up = re.search(r"单价([\d.]+)元", chunk)
            if up:
                rec["unit_price"] = float(up.group(1))

            pm = re.search(r"(近期降价\d+万|近期涨价\d+万)", chunk)
            if pm:
                rec["price_tip"] = pm.group(1)
            labs = [x.strip() for x in re.findall(r'class="lab[^"]*">([^<]+)<', chunk)]
            if labs:
                rec["tags"] = "；".join(dict.fromkeys(labs))  # 去重保序

            recs.append(rec)
        return recs

    COMMUNITY_FIELDS = {"建筑年代": "build_year", "规划户数": "households", "绿化情况": "green_ratio",
                        "容积比率": "plot_ratio", "物业费用": "property_fee", "车位个数": "parking",
                        "小区配套": "facilities", "产权性质": "property_type", "开发商名": "developer",
                        "物业公司": "property_co", "建筑结构": "structure", "建筑面积": "build_area"}

    def parse_community_html(self, html, url=""):
        """小区档案页 /xq/detail/{id}.html：label/value 对全收（2026-11-08 实测免登录）"""
        rec = {"source": self.SOURCE}
        t = re.search(r"<title>深圳(.+?)小区详情", html)
        if t:
            rec["name"] = t.group(1).strip()
        for label, value in re.findall(
                r'<span class="label">([^<]+)</span>\s*<span class="value">([^<]*)</span>', html):
            label = re.sub(r"\s+", "", label)
            k = self.COMMUNITY_FIELDS.get(label)
            if k and k not in rec:
                rec[k] = value.strip()
        return rec

    def fetch_community(self, conn, cfg, community_id=None):
        """抓一个小区档案；community_id 缺省取库里最新在售小区"""
        from core.db import upsert_community
        base = (cfg.get("base") or BASE).rstrip("/")
        if community_id is None:
            row = conn.execute(
                "SELECT source_community_id FROM listing WHERE source=? "
                "AND source_community_id IS NOT NULL AND source_community_id != '' "
                "ORDER BY last_seen DESC LIMIT 1", (self.SOURCE,)).fetchone()
            if not row:
                raise RuntimeError("listing 库里没有乐有家小区 id")
            community_id = row["source_community_id"]
        s = PoliteSession(self.SOURCE, cfg)
        url = f"{base}/xq/detail/{community_id}.html"
        html = s.get(url, referer=f"{base}/esf/", kind="community", name=f"xq-{community_id}")
        rec = self.parse_community_html(html)
        rec["source_community_id"] = str(community_id)
        rec["url"] = url
        row = conn.execute(
            "SELECT district, bizcircle, community_name FROM listing "
            "WHERE source=? AND source_community_id=? LIMIT 1",
            (self.SOURCE, str(community_id))).fetchone()
        if row:
            rec.setdefault("name", row["community_name"])
            rec.setdefault("district", row["district"])
            rec.setdefault("bizcircle", row["bizcircle"])
        upsert_community(conn, rec)
        conn.commit()
        return rec

    def fetch_list(self, conn, cfg, district=None, page=1):
        s = PoliteSession(self.SOURCE, cfg)
        url = self.list_url(cfg, district, page)
        name = f"{district or 'all'}-pg{page}"
        html = s.get(url, referer=BASE, kind="list", name=name)
        s.save_raw("list", name, html, url, conn=conn)
        recs = self.parse_list_html(html, url)
        counts = {"new": 0, "price": 0, "same": 0}
        for rec in recs:
            _, kind = upsert_listing(conn, rec)
            counts[kind] += 1
        conn.commit()
        return len(recs), counts
