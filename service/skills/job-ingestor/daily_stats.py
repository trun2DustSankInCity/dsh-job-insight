# -*- coding: utf-8 -*-
"""按天记录入库职位数量（独立表 job_daily_stats，避免统计时反复扫描 job_listings）"""
import os, sys
from datetime import datetime, timezone, timedelta
from pymongo import MongoClient

MONGODB_URI = os.environ.get("MONGODB_URI", "mongodb://localhost:27017")
DB_NAME = os.environ.get("MONGODB_DB", "job_data")
COLLECTION = "job_daily_stats"
TZ_SH = timezone(timedelta(hours=8))


def today_shanghai():
    return datetime.now(TZ_SH).strftime("%Y-%m-%d")


def bump_daily_count(date_str=None, delta=1, client=None):
    """某天入库数量 +delta（upsert）"""
    owns_client = client is None
    if owns_client:
        client = MongoClient(MONGODB_URI)
    try:
        coll = client[DB_NAME][COLLECTION]
        date_str = date_str or today_shanghai()
        coll.update_one(
            {"date": date_str},
            {"$inc": {"count": delta}, "$set": {"updatedAt": datetime.now(timezone.utc)}},
            upsert=True,
        )
        return date_str
    finally:
        if owns_client:
            client.close()


def rebuild_from_jobs():
    """按 job_listings.crawl_date（上海时区按天）重建统计表"""
    client = MongoClient(MONGODB_URI)
    coll = client[DB_NAME]["job_listings"]
    stats = client[DB_NAME][COLLECTION]
    counts = {}
    for d in coll.find({}, {"crawl_date": 1}):
        c = d.get("crawl_date")
        if not c:
            continue
        try:
            if isinstance(c, str):
                dt = datetime.fromisoformat(c.replace("Z", "+00:00"))
            else:
                dt = c
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            day = dt.astimezone(TZ_SH).strftime("%Y-%m-%d")
        except Exception:
            day = str(c)[:10]
        counts[day] = counts.get(day, 0) + 1
    stats.delete_many({})
    for day, n in sorted(counts.items()):
        stats.update_one({"date": day}, {"$set": {"date": day, "count": n, "updatedAt": datetime.now(timezone.utc)}}, upsert=True)
    stats.create_index("date", unique=True)
    client.close()
    return counts


if __name__ == "__main__":
    if "--rebuild" in sys.argv:
        print("rebuild:", rebuild_from_jobs())
    else:
        print("bumped:", bump_daily_count(delta=1))
