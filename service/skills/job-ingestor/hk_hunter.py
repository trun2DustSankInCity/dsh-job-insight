import os
# -*- coding: utf-8 -*-
"""香港劳工处互动就业服务 (jobs.gov.hk) 招聘爬虫
- 通过官方 quickview 搜索接口抓取职位列表 + jobCard 详情
- 解析 職位/公司/地區/職責/資歷/待遇/申請須知 等字段，写入 job_data.job_listings
用法:
  python hk_hunter.py --limit 15 --no-ingest   # 试抓
  python hk_hunter.py --apply                  # 抓取并入库
"""
import requests, re, time, json, os, sys, argparse
from bs4 import BeautifulSoup
from datetime import datetime, timezone
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import analyzer as A
import pymongo
from daily_stats import bump_daily_count

BASE = "https://www2.jobs.gov.hk"
MONGODB_URI = os.environ.get("MONGODB_URI") or os.environ.get("MONGO_URI") or "mongodb://localhost:27017"
DB_NAME = os.environ.get("MONGODB_DB", "job_data")
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36"
HEADERS = {"User-Agent": UA, "Accept-Language": "zh-HK,zh;q=0.9,en;q=0.6"}
DEFAULT_WORKSPACE = os.path.join(os.path.expanduser("~"), ".job-insight", "workspace")
PLAN_PATH = os.path.join(os.environ.get("JOB_INSIGHT_WORKSPACE", DEFAULT_WORKSPACE), "search_plan.json")
FALLBACK_KEYWORDS = ["AI", "人工智能", "機器學習", "數據", "大模型", "算法", "軟件", "Python", "數據平台", "RAG"]
TECH_RE = re.compile(r"AI|人工智能|智能|數據|数据|資料|大模型|算法|軟件|软件|程式|Python|Java|雲|雲端|云|網絡|网络|資訊|信息|電腦|电脑|系統|系统|工程師|工程师|開發|开发|分析|機器學習|机器学习|自動化|自动化|IT|LLM|RAG|Agent|DevOps|SRE|前端|後端|后端|全棧|全栈|金融科技|基礎設施|基础设施|自然語言|自然语言|計算機視覺|计算机视觉|推薦|推荐|數據科學|数据科学|產品經理|产品经理|應用|应用", re.I)

# 简体 -> 繁体（用于香港劳工处搜索）
TRAD_PAIRS = [
    ("数据平台", "數據平台"), ("数据科学", "數據科學"), ("数据分析", "數據分析"), ("大数据", "大數據"), ("数据库", "數據庫"),
    ("机器学习平台", "機器學習平台"), ("机器学习", "機器學習"), ("深度学习", "深度學習"), ("自然语言处理", "自然語言處理"),
    ("计算机视觉", "計算機視覺"), ("推荐系统", "推薦系統"), ("推荐算法", "推薦算法"), ("应用开发", "應用開發"),
    ("后端开发", "後端開發"), ("前端开发", "前端開發"), ("软件开发", "軟件開發"), ("产品经理", "產品經理"),
    ("基础设施", "基礎設施"), ("云计算", "雲計算"), ("网络", "網絡"), ("系统", "系統"), ("架构", "架構"),
    ("算法工程师", "算法工程師"), ("开发工程师", "開發工程師"), ("工程师", "工程師"), ("测试", "測試"),
    ("运维", "運維"), ("研发", "研發"), ("数据", "數據"), ("软件", "軟件"), ("开发", "開發"), ("应用", "應用"),
    ("金融科技", "金融科技"), ("大模型", "大模型"), ("人工智能", "人工智能"), ("机器学习", "機器學習"),
]
PLAN_TERMS_ZH = ["AI", "大模型", "人工智能", "機器學習", "機器學習平台", "數據", "數據平台", "大數據", "數據分析", "數據科學",
                 "算法", "Python", "後端", "前端", "軟件", "開發", "RAG", "Agent", "LLM", "NLP", "自然語言處理",
                 "計算機視覺", "推薦系統", "金融科技", "AI應用", "應用開發", "基礎設施", "產品經理", "工程師", "系統", "雲"]


def to_trad(s):
    out = s or ""
    for a, b in sorted(TRAD_PAIRS, key=lambda x: -len(x[0])):
        out = out.replace(a, b)
    return out


def load_plan_terms():
    """从简历生成的 search_plan.json 生成香港搜索关键词与筛选条件"""
    try:
        plan = json.load(open(PLAN_PATH, encoding="utf-8-sig"))
    except Exception:
        return FALLBACK_KEYWORDS, []
    kws = []
    def add(x):
        x = (x or "").strip()
        if x and x not in kws and len(x) <= 14:
            kws.append(x)
    # 1) 目标岗位中的技术方向词（繁体）
    for tj in plan.get("target_jobs", []):
        tj_s = re.sub(r"[（(].*?[)）]", "", tj or "").strip()
        simple = tj_s
        mapping = {"数据平台": "數據平台", "数据科学": "數據科學", "数据分析": "數據分析", "大模型": "大模型", "机器学习": "機器學習",
                   "自然语言处理": "自然語言處理", "计算机视觉": "計算機視覺", "推荐": "推薦", "金融科技": "金融科技", "AI应用": "AI應用",
                   "应用开发": "應用開發", "后端": "後端", "Python": "Python", "RAG": "RAG", "Agent": "Agent", "AI": "AI",
                   "基础设施": "基礎設施", "产品经理": "產品經理", "大数据": "大數據", "机器学习平台": "機器學習平台", "数据": "數據"}
        for k, v in mapping.items():
            if k.lower() in simple.lower():
                add(v)
        if len(kws) >= 12:
            break
    # 2) 搜索关键词 API 的高频词
    freq = {}
    for _, arr in (plan.get("search_keywords_api") or {}).items():
        for x in arr or []:
            x2 = to_trad(x)
            freq[x2] = freq.get(x2, 0) + 1
    for x, _n in sorted(freq.items(), key=lambda kv: -kv[1]):
        add(x)
        if len(kws) >= 16:
            break
    if not kws:
        kws = list(FALLBACK_KEYWORDS)
    # 3) 用于详情过滤的词表（繁体+简体）
    terms = []
    for t in PLAN_TERMS_ZH:
        terms.append(t)
        terms.append(t.replace("數據", "数据").replace("機器", "机器").replace("學習", "学习").replace("開發", "开发").replace("應用", "应用").replace("軟件", "软件").replace("工程師", "工程师").replace("產品經理", "产品经理").replace("基礎設施", "基础设施").replace("自然語言處理", "自然语言处理").replace("計算機視覺", "计算机视觉").replace("推薦系統", "推荐系统").replace("金融科技", "金融科技").replace("數據科學", "数据科学"))
    return kws[:16], sorted(set(terms))
HK_DISTRICTS = ["香港","中西區","中環","東區","南區","灣仔","灣仔區","西區","九龍","九龍城區","觀塘","深水埗","黃大仙","油尖旺","葵青","新界","北區","新界北區","西貢","沙田","大埔","荃灣","屯門","元朗","離島","長洲","大嶼山","其他離島"]
WORK = os.path.join(os.environ.get("JOB_INSIGHT_WORKSPACE", DEFAULT_WORKSPACE), "_job_reanalyze")
OUT_JSON = os.path.join(WORK, "hk_jobs_raw.json")


def norm_space(s):
    return re.sub(r"\s+", " ", s or "").strip()


def parse_fields(text):
    t = norm_space(text)
    labels = ["編號", "日期", "職位", "公司/僱主名稱", "地區", "行業", "職責", "資歷", "待遇", "申請須知", "備註"]
    pos = []
    for lb in labels:
        m = re.search(re.escape(lb) + r"\s*:", t)
        if m:
            pos.append((m.start(), m.end(), lb))
    pos.sort()
    out = {}
    for i, (st, en, lb) in enumerate(pos):
        end = pos[i + 1][0] if i + 1 < len(pos) else len(t)
        val = t[en:end].strip()
        out[lb] = val
    return out


def search_page(session, keyword, page=1):
    r = session.get(BASE + "/0/tc/", timeout=20)
    soup = BeautifulSoup(r.text, "html.parser")
    form = soup.find("form", action=re.compile("jobsearch/simple"))
    if not form:
        raise RuntimeError("homepage form not found")
    token = form.find("input", {"name": "__RequestVerificationToken"})["value"]
    data = {
        "__RequestVerificationToken": token, "Criteria.jobType": "", "Criteria.industry": "",
        "Criteria.selectedDistricts": "", "Criteria.displayMoreVac": "false", "Criteria.salaryFr": "",
        "Criteria.salaryTo": "", "Criteria.searchField": keyword, "Criteria.searchByOption": "1", "IsMobile": "False",
    }
    r2 = session.post(BASE + "/0/tc/jobseeker/jobsearch/simple/", data=data, timeout=25, allow_redirects=True)
    cards = []
    html = r2.text
    for page_no in range(1, page + 1):
        if page_no > 1:
            r3 = session.get(BASE + "/0/tc/jobseeker/jobsearch/quickview/?direct=False&page=%d" % page_no, timeout=25)
            html = r3.text
        s2 = BeautifulSoup(html, "html.parser")
        for it in s2.select("div.row.item"):
            card = it.get("data-jobcard")
            if not card:
                continue
            tdiv = it.select_one("div.col > div.d-flex > div")
            title = tdiv.get_text(" ", strip=True) if tdiv else ""
            salary_div = it.select_one(".icon_salary")
            addr_div = it.select_one(".icon_address")
            hold = it.select_one("input[type=hidden]")
            orderno = hold.get("value") if hold else (it.get("data-prev") or "")
            cards.append({
                "orderno": orderno,
                "title": title,
                "salary_hint": salary_div.get_text(" ", strip=True) if salary_div else "",
                "location_hint": addr_div.get_text(" ", strip=True) if addr_div else "",
                "card": card.replace("&amp;", "&"),
                "keyword": keyword,
            })
        time.sleep(0.3)
    return cards


def fetch_detail(session, card):
    url = BASE + card
    r = session.get(url, timeout=25)
    if r.status_code != 200:
        return None
    soup = BeautifulSoup(r.text, "html.parser")
    for x in soup(["script", "style"]):
        x.decompose()
    txt = norm_space(soup.get_text(" ", strip=True))
    f = parse_fields(txt)
    if not f.get("職位"):
        return None
    title = f.get("職位", "")
    company = f.get("公司/僱主名稱", "")
    location = f.get("地區", "")
    duty = f.get("職責", "")
    qual = f.get("資歷", "")
    pay = f.get("待遇", "")
    apply_info = f.get("申請須知", "")
    remark = f.get("備註", "")
    desc_parts = []
    if duty: desc_parts.append("職責：" + duty)
    if qual: desc_parts.append("資歷：" + qual)
    if apply_info: desc_parts.append("申請須知：" + apply_info)
    if remark and "GBA" not in remark[:20] and len(remark) < 400: desc_parts.append("備註：" + remark)
    description = "\n".join(desc_parts)[:4000]
    # salary: 取待遇第一段
    sal = re.split(r"[，,；;]\s*(?=有|每週|每天|星期一|提供|員工|酌情|年假|醫療|強積金)", pay)[0].strip() if pay else ""
    sal = sal[:40] if sal else ""
    # city_norm
    loc = location.strip()
    MAINLAND = {"深圳": "深圳", "廣州": "广州", "東莞": "东莞", "佛山": "佛山", "珠海": "珠海", "惠州": "惠州", "江門": "江门", "中山": "中山", "北京": "北京", "上海": "上海", "杭州": "杭州", "成都": "成都", "南京": "南京", "武漢": "武汉", "西安": "西安", "蘇州": "苏州", "廈門": "厦门"}
    hit_main = next((v for k, v in MAINLAND.items() if k in loc), "")
    if loc in ("內地", "中國") or loc.startswith("香港以外"):
        city_norm = ""
    elif hit_main:
        city_norm = hit_main
    else:
        city_norm = "香港"
    # education
    edu = ""
    if "博士" in qual: edu = "博士"
    elif "碩士" in qual or "研究生" in qual: edu = "硕士"
    elif "學士" in qual or "學位" in qual: edu = "本科"
    elif "專上教育" in qual or "副學位" in qual or "文憑" in qual: edu = "大专"
    elif "中學" in qual: edu = "高中"
    exp = A.extract_experience_rule(qual + " " + duty + " " + title, title)
    job_type = A.infer_job_type(title, description)
    url_out = BASE + card
    raw = {
        "title": title, "company": company, "location": loc, "city_norm": city_norm,
        "description": description, "salary": sal, "education": edu, "experience": exp,
        "job_type": job_type, "notes": "", "url": url_out, "source": "hk_labour_ias",
        "update_date": f.get("日期", ""),
    }
    return raw


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--apply", action="store_true")
    ap.add_argument("--no-ingest", action="store_true")
    ap.add_argument("--limit", type=int, default=120)
    ap.add_argument("--pages", type=int, default=1)
    args = ap.parse_args()
    os.makedirs(WORK, exist_ok=True)
    session = requests.Session()
    session.headers.update(HEADERS)
    kws, plan_terms = load_plan_terms()
    if plan_terms:
        plan_re = re.compile("|".join(re.escape(x) for x in sorted(plan_terms, key=len, reverse=True)), re.I)
    else:
        plan_re = TECH_RE
    print("resume plan keywords:", kws, flush=True)
    seen = {}
    for kw in kws:
        try:
            cards = search_page(session, kw, args.pages)
        except Exception as e:
            print("search fail", kw, type(e).__name__, str(e)[:80])
            continue
        added = 0
        for c in cards:
            key = c["orderno"] or c["card"]
            if key in seen:
                continue
            # 标题预过滤：非科技类跳过（但保留标题含搜索关键字的）
            if not (TECH_RE.search(c["title"]) or plan_re.search(c["title"]) or kw.lower() in c["title"].lower()):
                continue
            seen[key] = c
            added += 1
        print("keyword", kw, "cards", len(cards), "new-tech", added, flush=True)
        time.sleep(0.4)
    items = list(seen.values())[: args.limit]
    print("unique candidates:", len(seen), "fetching details:", len(items), flush=True)
    jobs = []
    for i, c in enumerate(items, 1):
        try:
            detail = fetch_detail(session, c["card"])
            if detail and TECH_RE.search(detail["title"] + " " + detail["description"]) and plan_re.search(detail["title"] + " " + detail["description"] + " " + detail["company"]):
                jobs.append(detail)
        except Exception as e:
            print("detail fail", c.get("title"), type(e).__name__, str(e)[:60])
        if i % 10 == 0:
            print("detail progress", i, "/", len(items), "kept", len(jobs), flush=True)
        time.sleep(0.15)
    json.dump(jobs, open(OUT_JSON, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print("fetched details:", len(jobs), "saved", OUT_JSON, flush=True)
    if args.no_ingest or not args.apply:
        for j in jobs[:3]:
            print(json.dumps(j, ensure_ascii=True)[:500])
        return
    mongo_client = pymongo.MongoClient(MONGODB_URI)
    coll = mongo_client[DB_NAME]["job_listings"]
    coll.create_index("url", unique=True, sparse=True)
    now = datetime.now(timezone.utc).isoformat()
    ins = upd = same = 0
    for j in jobs:
        doc = {
            "title": j["title"], "company": j["company"], "location": j["location"], "city_norm": j["city_norm"],
            "description": j["description"], "salary": j["salary"], "education": j["education"], "experience": j["experience"],
            "job_type": j["job_type"], "notes": "", "url": j["url"], "source": "hk_labour_ias",
            "update_date": j.get("update_date", ""),
            "verify_source": "hk_labour_rules", "verified_at": now,
        }
        content_hash = A.job_content_hash(doc)
        ins_fields = {"job_type": doc.pop("job_type"), "notes": doc.pop("notes")}
        existing = coll.find_one({"url": doc["url"]}, {"content_hash": 1})
        changed = existing is None or existing.get("content_hash") != content_hash
        set_fields = {**doc, "content_hash": content_hash}
        if existing is not None and changed:
            set_fields["is_vectorized"] = False
        update = {
            "$set": set_fields,
            "$setOnInsert": {**ins_fields, "crawl_date": now, "is_vectorized": False},
        }
        r = coll.update_one({"url": doc["url"]}, update, upsert=True)
        if r.upserted_id:
            ins += 1
            try:
                bump_daily_count(delta=1, client=mongo_client)
            except Exception as e:
                print("daily stats failed:", e, flush=True)
        elif changed:
            upd += 1
        else:
            same += 1
    mongo_client.close()
    print("ingest done: inserted", ins, "updated", upd, "unchanged", same, flush=True)


if __name__ == "__main__":
    main()
