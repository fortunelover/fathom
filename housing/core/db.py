# -*- coding: utf-8 -*-
"""SQLite 库：schema + upsert + 价格流水"""
import sqlite3
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
RAW_DIR = DATA_DIR / "raw"
DB_PATH = DATA_DIR / "house.db"


def now_iso():
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


SCHEMA = """
CREATE TABLE IF NOT EXISTS listing (
  id INTEGER PRIMARY KEY,
  source TEXT NOT NULL,
  source_listing_id TEXT NOT NULL,
  url TEXT, title TEXT,
  community_name TEXT, district TEXT, bizcircle TEXT,
  source_community_id TEXT,
  layout TEXT, area_sqm REAL, orientation TEXT, decoration TEXT,
  floor_desc TEXT, build_year TEXT, elevator TEXT,
  total_price_wan REAL, unit_price REAL,
  followers INTEGER, follow_text TEXT,
  tags TEXT, price_tip TEXT,
  first_seen TEXT, last_seen TEXT, active INTEGER DEFAULT 1,
  UNIQUE(source, source_listing_id)
);
CREATE TABLE IF NOT EXISTS price_log (
  id INTEGER PRIMARY KEY,
  listing_id INTEGER NOT NULL,
  ts TEXT, total_price_wan REAL, unit_price REAL
);
CREATE TABLE IF NOT EXISTS raw_html (
  id INTEGER PRIMARY KEY, source TEXT, kind TEXT,
  url TEXT, path TEXT, fetched_at TEXT
);
CREATE TABLE IF NOT EXISTS community (
  id INTEGER PRIMARY KEY,
  source TEXT NOT NULL, source_community_id TEXT NOT NULL,
  name TEXT, district TEXT, bizcircle TEXT,
  build_year TEXT, households TEXT, green_ratio TEXT, plot_ratio TEXT,
  property_fee TEXT, parking TEXT, facilities TEXT,
  property_type TEXT, developer TEXT, property_co TEXT, structure TEXT, build_area TEXT,
  url TEXT, fetched_at TEXT,
  UNIQUE(source, source_community_id)
);
CREATE TABLE IF NOT EXISTS community_coords (
  name TEXT PRIMARY KEY,
  lat REAL, lng REAL, coord_sys TEXT,
  source TEXT, updated_at TEXT
);
"""


def upsert_community(conn, rec):
    row = conn.execute(
        "SELECT id FROM community WHERE source=? AND source_community_id=?",
        (rec["source"], rec["source_community_id"]),
    ).fetchone()
    if row is None:
        cols = [k for k in rec if k != "fetched_at"]
        conn.execute(
            f"INSERT INTO community ({','.join(cols)}, fetched_at) "
            f"VALUES ({','.join(':' + c for c in cols)}, :fetched_at)",
            {**rec, "fetched_at": now_iso()},
        )
        return conn.execute("SELECT last_insert_rowid()").fetchone()[0], "new"
    sets = ", ".join(f"{k}=:{k}" for k in rec)
    conn.execute(
        f"UPDATE community SET {sets}, fetched_at=:ts WHERE id=:id",
        {**rec, "ts": now_iso(), "id": row["id"]},
    )
    return row["id"], "same"


def connect():
    DATA_DIR.mkdir(exist_ok=True)
    conn = sqlite3.connect(DB_PATH, timeout=30)
    conn.execute("PRAGMA journal_mode=WAL")  # 服务读/采集写并发
    conn.execute("PRAGMA busy_timeout=30000")
    conn.row_factory = sqlite3.Row
    conn.executescript(SCHEMA)
    # 存量库平滑加列（SQLite 无 IF NOT EXISTS ADD COLUMN）
    for ddl in ("ALTER TABLE listing ADD COLUMN lat REAL",
                "ALTER TABLE listing ADD COLUMN lng REAL"):
        try:
            conn.execute(ddl)
        except sqlite3.OperationalError:
            pass
    return conn


def upsert_listing(conn, rec):
    """按 (source, source_listing_id) upsert；变价记 price_log。
    返回 (id, 状态)：状态 ∈ new(新挂牌) / price(调价) / same(无变化)"""
    row = conn.execute(
        "SELECT id, total_price_wan, unit_price FROM listing WHERE source=? AND source_listing_id=?",
        (rec["source"], rec["source_listing_id"]),
    ).fetchone()
    ts = now_iso()
    if row is None:
        cols = list(rec.keys())
        conn.execute(
            f"INSERT INTO listing ({','.join(cols)}, first_seen, last_seen) "
            f"VALUES ({','.join(':' + c for c in cols)}, :first_seen, :last_seen)",
            {**rec, "first_seen": ts, "last_seen": ts},
        )
        lid = conn.execute("SELECT last_insert_rowid()").fetchone()[0]
        conn.execute(
            "INSERT INTO price_log (listing_id, ts, total_price_wan, unit_price) VALUES (?,?,?,?)",
            (lid, ts, rec.get("total_price_wan"), rec.get("unit_price")),
        )
        return lid, "new"
    lid = row["id"]
    changed = rec.get("total_price_wan") != row["total_price_wan"] or rec.get("unit_price") != row["unit_price"]
    sets = ", ".join(f"{k}=:{k}" for k in rec)
    conn.execute(
        f"UPDATE listing SET {sets}, last_seen=:ts, active=1 WHERE id=:id",
        {**rec, "ts": ts, "id": lid},
    )
    if changed:
        conn.execute(
            "INSERT INTO price_log (listing_id, ts, total_price_wan, unit_price) VALUES (?,?,?,?)",
            (lid, ts, rec.get("total_price_wan"), rec.get("unit_price")),
        )
        return lid, "price"
    return lid, "same"
