"""
职位数据入库器：读取 raw_jobs.json -> 标准化（含城市/经验/学历/薪资抽取归一化）-> 存入MongoDB。
"""
import json
import os
import sys
from datetime import datetime, timezone
from pymongo import MongoClient

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from analyzer import analyze_rule_based, normalize_experience, normalize_education, normalize_salary, job_content_hash
from daily_stats import bump_daily_count

# 配置
MONGODB_URI = os.environ.get("MONGODB_URI", "mongodb://localhost:27017")
DB_NAME = os.environ.get("MONGODB_DB", "job_data")
COLLECTION = "job_listings"
WORKSPACE = os.environ.get("JOB_INSIGHT_WORKSPACE", os.path.join(os.path.expanduser("~"), ".job-insight", "workspace"))


def standardize(job: dict) -> dict:
    """将原始职位字典转为标准格式：抽取/归一化 城市、经验、学历、薪资。

    修复内容：
    - 保留原始 source / update_date，不再无条件写成 official_hunter
    - 新增 city_norm（归一化城市）与 location_raw（原始地点）
    - 通过 analyzer 从标题/描述中抽取城市、经验、学历、薪资；规则抽不到时保留原始字段
    """
    now = datetime.now(timezone.utc).isoformat()
    raw_location = (job.get("location") or "").strip()
    raw_salary = (job.get("salary") or "").strip()
    raw_experience = (job.get("experience") or "").strip()
    raw_education = (job.get("education") or "").strip()
    raw_job_type = (job.get("job_type") or "").strip()

    base = {
        "title": job.get("title", ""),
        "company": job.get("company", ""),
        "location_raw": raw_location,
        "salary": raw_salary,
        "description": job.get("description", ""),
        "url": job.get("url", ""),
        "source": job.get("source") or "official_hunter",
        "update_date": job.get("update_date", ""),
        "crawl_date": now,
        "education": raw_education,
        "experience": raw_experience,
        "is_vectorized": False,  # 标记为尚未向量化
    }
    analysis = analyze_rule_based(base)
    cities = analysis["cities"]
    raw_company = (job.get("company") or "").strip()
    company = raw_company or analysis["company"]
    return {
        **base,
        "company": company,
        "company_source": ("existing" if raw_company else analysis["company_source"]) if company else "",
        "location": "、".join(cities) if cities else raw_location,
        "city_norm": analysis["city"],
        "experience": analysis["experience"] or normalize_experience(raw_experience) or raw_experience,
        "education": analysis["education"] or normalize_education(raw_education) or raw_education,
        "salary": analysis["salary"] or normalize_salary(raw_salary) or raw_salary,
        "verify_source": "rules",
        "verified_at": now,
        "job_type": raw_job_type if raw_job_type in ("正式", "实习") else analysis["job_type"],
        "notes": job.get("notes") or "",
    }


def main():
    raw_path = os.path.join(WORKSPACE, "raw_jobs.json")
    if not os.path.exists(raw_path):
        print("未找到 raw_jobs.json，无法入库。")
        raise SystemExit(2)

    with open(raw_path, "r", encoding="utf-8-sig") as f:
        jobs = json.load(f)

    if not isinstance(jobs, list):
        print("raw_jobs.json 格式错误：顶层必须是数组。")
        raise SystemExit(2)
    if not jobs:
        print("没有职位数据需要入库。")
        return

    # 连接MongoDB
    client = MongoClient(MONGODB_URI)
    db = client[DB_NAME]
    coll = db[COLLECTION]

    # 确保url有唯一索引（sparse允许空值）
    coll.create_index("url", unique=True, sparse=True)

    inserted = updated = unchanged = 0
    for job in jobs:
        std = standardize(job)
        url = std["url"]
        if not url:
            continue
        content_hash = job_content_hash(std)
        crawl_date = std.pop("crawl_date")
        std.pop("is_vectorized", None)
        ins_fields = {"job_type": std.pop("job_type"), "notes": std.pop("notes")}
        try:
            existing = coll.find_one({"url": url}, {"content_hash": 1})
            changed = existing is None or existing.get("content_hash") != content_hash
            set_fields = {**std, "content_hash": content_hash}
            if existing is not None and changed:
                set_fields["is_vectorized"] = False
            # crawl_date/is_vectorized 仅在真正新建时写入；旧职位没有被
            # 改动内容时不重置向量标记，也不重写其首次抓取日期。
            update = {
                "$set": set_fields,
                "$setOnInsert": {**ins_fields, "crawl_date": crawl_date, "is_vectorized": False},
            }
            res = coll.update_one({"url": url}, update, upsert=True)
            if getattr(res, "upserted_id", None) is not None:
                inserted += 1
                try:
                    bump_daily_count(delta=1)
                except Exception as ne:
                    print(f"日统计写入失败 [{std.get('title', '未知')}]: {ne}")
            elif changed:
                updated += 1
            else:
                unchanged += 1
        except Exception as e:
            print(f"入库失败 [{std.get('title', '未知')}]: {e}")

    client.close()
    print(f"入库完成：新增 {inserted} 条，内容更新 {updated} 条，未变化 {unchanged} 条。")


if __name__ == "__main__":
    main()
