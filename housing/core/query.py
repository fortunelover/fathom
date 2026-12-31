# -*- coding: utf-8 -*-
"""筛选条件 → SQL（CLI 的 nl 与服务端 API 共用）"""


def norm_districts(names):
    out = []
    for d in names or []:
        d = (d or "").strip()
        if d:
            out.append(d if d.endswith("区") else d + "区")
    return out


def build_sql(f, limit=50):
    """f: {districts, min_total_wan, max_total_wan, rooms, min_area, max_area,
           orientation_contains, q(关键词)} → (sql, params)"""
    sql = (
        "SELECT id, source, title, community_name, district, bizcircle, layout, area_sqm, "
        "orientation, decoration, floor_desc, build_year, total_price_wan, unit_price, "
        "followers, follow_text, tags, price_tip, url, first_seen, last_seen "
        "FROM listing WHERE active=1"
    )
    cond, params = [], []
    if f.get("ref"):
        cond.append("id = ?")
        params.append(int(f["ref"]))
    ds = norm_districts(f.get("districts"))
    if ds:
        cond.append(f"district IN ({','.join('?' * len(ds))})")
        params += ds
    if f.get("min_total_wan") is not None:
        cond.append("total_price_wan >= ?")
        params.append(f["min_total_wan"])
    if f.get("max_total_wan") is not None:
        cond.append("total_price_wan <= ?")
        params.append(f["max_total_wan"])
    if f.get("min_area") is not None:
        cond.append("area_sqm >= ?")
        params.append(f["min_area"])
    if f.get("max_area") is not None:
        cond.append("area_sqm <= ?")
        params.append(f["max_area"])
    rooms = [r for r in (f.get("rooms") or []) if r]
    if rooms:
        cond.append("(" + " OR ".join("layout LIKE ?" for _ in rooms) + ")")
        params += [f"%{r}室%" for r in rooms]
    if f.get("orientation_contains"):
        cond.append("orientation LIKE ?")
        params.append(f"%{f['orientation_contains']}%")
    if f.get("q"):
        cond.append("(title LIKE ? OR community_name LIKE ?)")
        params += [f"%{f['q']}%", f"%{f['q']}%"]
    if cond:
        sql += " AND " + " AND ".join(cond)
    sql += " ORDER BY total_price_wan ASC LIMIT ?"
    params.append(int(limit))
    return sql, params
