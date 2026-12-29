"""官网猎头：按 search_plan.json 的查询抓取招聘页面并输出 raw_jobs.json。

说明：当前实现为“通用搜索 -> 页面正文 -> 可选 DeepSeek 结构化抽取”，
并不具备对各企业官网/ATS 的专用 API。无 Key 或模型失败时使用确定性的
页面正文兜底，保证流水线仍能产出待入库的原始职位。
"""
import json
import os
import re
import subprocess
import sys
import time

WORKSPACE = os.environ.get("JOB_INSIGHT_WORKSPACE", os.path.join(os.path.expanduser("~"), ".job-insight", "workspace"))
SEARCH_SCRIPT = os.environ.get("JOB_INSIGHT_SEARCH_SCRIPT") or os.path.join(
    WORKSPACE, "skills", "deepseek-web-search", "skill.py"
)
MAX_PAGES = max(1, int(os.environ.get("JOB_INSIGHT_HUNTER_MAX_PAGES") or 30))
PAGE_WAIT_MS = max(0, int(os.environ.get("JOB_INSIGHT_HUNTER_PAGE_WAIT_MS") or 2000))
FETCH_MODE = (os.environ.get("JOB_INSIGHT_HUNTER_FETCH") or "auto").strip().lower()
USE_LLM = (os.environ.get("JOB_INSIGHT_HUNTER_USE_LLM") or "1").strip().lower() not in ("0", "false", "no", "off")
EXTRACT_MODEL = os.environ.get("JOB_INSIGHT_HUNTER_MODEL") or os.environ.get("DEEPSEEK_ANALYSIS_MODEL") or "deepseek-chat"
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"
BLOCKED_TITLE_RE = re.compile(
    r"^(?:Loading\s+https?://|.*(?:安全验证|访问受限|访问验证|人机验证|验证码|请先登录|用户登录|登录/注册|扫码登录|Access Denied|Just a moment|Attention Required).*)$",
    re.I,
)
JOB_HINT_RE = re.compile(
    r"招聘|职位|岗位|工程师|开发|算法|架构|数据|产品|运营|设计|研究|分析|顾问|专员|经理|实习|"
    r"engineer|developer|manager|analyst|designer|scientist|specialist|consultant|intern|recruit|hiring|career|job|position",
    re.I,
)

_llm_client = None
_llm_checked = False


def _dedupe(seq):
    seen = set()
    out = []
    for item in seq:
        if item and item not in seen:
            seen.add(item)
            out.append(item)
    return out


def get_llm_client():
    """Lazily create the DeepSeek client; never fail import when key is absent."""
    global _llm_client, _llm_checked
    if _llm_checked:
        return _llm_client
    _llm_checked = True
    if not USE_LLM:
        print("[hunter] LLM extraction disabled; using deterministic fallback", flush=True)
        return None
    key = (os.environ.get("DEEPSEEK_API_KEY") or "").strip()
    if not key:
        print("[hunter] DEEPSEEK_API_KEY not configured; using deterministic fallback", flush=True)
        return None
    try:
        from openai import OpenAI
        _llm_client = OpenAI(
            api_key=key,
            base_url=os.environ.get("DEEPSEEK_BASE_URL") or "https://api.deepseek.com",
            timeout=60,
        )
    except Exception as e:
        print(f"[hunter] cannot initialize DeepSeek client, using fallback: {e}", flush=True)
        _llm_client = None
    return _llm_client


def search_with_deepseek(query: str) -> list:
    """Call the search helper via the current interpreter; degrade safely."""
    cmd = [sys.executable, SEARCH_SCRIPT, query]
    result = None
    try:
        result = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=180,
            encoding="utf-8",
            errors="replace",
        )
        if result.returncode != 0:
            print(f"[hunter] search helper exited {result.returncode}: {(result.stderr or '')[:300]}", flush=True)
            return []
    except subprocess.TimeoutExpired:
        print(f"[hunter] search timed out for: {query}", flush=True)
        return []
    except Exception as e:
        print(f"[hunter] search failed for {query}: {e}", flush=True)
        return []
    out = (result.stdout or "").strip()
    if not out:
        return []
    try:
        data = json.loads(out)
        return data if isinstance(data, list) else []
    except Exception:
        urls = [u.rstrip('),.;') for u in re.findall(r'https?://[^\s"\']+', out)]
        return [{"url": u, "title": "", "snippet": ""} for u in _dedupe(urls)]


def _fetch_requests(url: str):
    import requests
    from bs4 import BeautifulSoup
    res = requests.get(url, headers={"User-Agent": UA}, timeout=20)
    res.raise_for_status()
    soup = BeautifulSoup(res.text, "html.parser")
    for tag in soup(["script", "style", "noscript"]):
        tag.decompose()
    page_title = soup.title.get_text(" ", strip=True) if soup.title else ""
    h1 = soup.find("h1")
    heading = h1.get_text(" ", strip=True) if h1 else ""
    text = soup.get_text("\n", strip=True)
    return page_title, heading, text


def _fetch_playwright(url: str):
    from playwright.sync_api import sync_playwright
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(user_agent=UA)
        try:
            page.goto(url, timeout=30000, wait_until="domcontentloaded")
            if PAGE_WAIT_MS:
                page.wait_for_timeout(PAGE_WAIT_MS)
            page_title = page.title()
            heading = ""
            try:
                heading = page.locator("h1").first.inner_text(timeout=1000).strip()
            except Exception:
                heading = ""
            text = page.inner_text("body")
            return page_title, heading, text
        finally:
            browser.close()


def fetch_page(url: str):
    """Fetch page text. Requests fallback keeps the pipeline usable without a browser."""
    if FETCH_MODE != "requests":
        try:
            return _fetch_playwright(url)
        except Exception as e:
            print(f"[hunter] Playwright failed for {url}, falling back to requests: {e}", flush=True)
    try:
        return _fetch_requests(url)
    except Exception as e:
        print(f"抓取页面失败 {url}: {e}", flush=True)
        return None


def clean_title(page_title: str, heading: str) -> str:
    title = (heading or "").strip()
    if len(title) < 2:
        title = (page_title or "").strip()
        title = re.split(r"\s+[-_|｜]\s+", title)[0].strip()
    return title[:150]


def is_unusable_page(page_title: str, heading: str, text: str) -> bool:
    """Reject login / verification / anti-bot interstitials before extraction."""
    page_title = (page_title or "").strip()
    heading = (heading or "").strip()
    text = (text or "").strip()
    title = clean_title(page_title, heading)
    if not title:
        return True
    if re.match(r"^Loading\s+https?://", page_title, re.I):
        return True
    if BLOCKED_TITLE_RE.search(title) or BLOCKED_TITLE_RE.search(heading):
        return True
    if len(text) < 120:
        return True
    hint = page_title + "\n" + heading + "\n" + text[:1500]
    if not JOB_HINT_RE.search(hint):
        return True
    # Short pages full of login/verification copy are not job descriptions.
    short_text = text[:600]
    if re.search(r"安全验证|滑动验证|验证码|扫码登录|登录后查看|请先登录|请登录后|人机验证|访问受限", short_text) and len(text) < 800:
        return True
    return False


def fallback_extract(url: str, page_title: str, heading: str, text: str) -> dict:
    title = clean_title(page_title, heading)
    if not title:
        first_line = next((line.strip() for line in text.splitlines() if line.strip()), "")
        title = first_line[:100] or "未命名职位"
    return {
        "title": title,
        "company": "",
        "location": "",
        "description": (text or "")[:4000],
        "salary": "",
        "education": "",
        "experience": "",
        "url": url,
    }


def _parse_json_content(content: str):
    text = (content or "").strip()
    text = re.sub(r"^```(?:json)?\s*", "", text)
    text = re.sub(r"\s*```$", "", text)
    return json.loads(text)


def extract_job_detail(url: str):
    fetched = fetch_page(url)
    if not fetched:
        return None
    page_title, heading, text = fetched
    if not text or len(text) < 50:
        print(f"[hunter] page has too little text, skipped: {url}", flush=True)
        return None
    if is_unusable_page(page_title, heading, text):
        print(f"[hunter] login/verification/non-job page skipped: {url} title={clean_title(page_title, heading)!r}", flush=True)
        return None

    client = get_llm_client()
    if client is not None:
        prompt = (
            "从下面的招聘网页文本中提取职位详细信息，返回严格 JSON。\n"
            "格式如下：\n"
            "{\n"
            '  "title": "职位名称",\n'
            '  "company": "公司/单位名称",\n'
            '  "location": "工作地点",\n'
            '  "description": "职位描述全文",\n'
            '  "salary": "薪资范围",\n'
            '  "education": "学历要求",\n'
            '  "experience": "经验要求",\n'
            f'  "url": "{url}"\n'
            "}\n"
            "如果某个字段信息缺失，请设为空字符串。不要添加任何额外的解释。\n"
            f"【网页文本】\n{text[:4000]}"
        )
        try:
            resp = client.chat.completions.create(
                model=EXTRACT_MODEL,
                messages=[{"role": "user", "content": prompt}],
                temperature=0,
                response_format={"type": "json_object"},
            )
            parsed = _parse_json_content(resp.choices[0].message.content)
            if isinstance(parsed, dict) and (parsed.get("title") or parsed.get("description")):
                parsed["url"] = url
                parsed["title"] = str(parsed.get("title") or clean_title(page_title, heading) or "未命名职位")[:150]
                parsed["description"] = str(parsed.get("description") or text[:4000])[:4000]
                for key in ("company", "location", "salary", "education", "experience"):
                    parsed[key] = str(parsed.get(key) or "")
                    parsed[key] = "" if parsed[key] == "未说明" else parsed[key]
                return parsed
            print(f"[hunter] LLM returned incomplete JSON, using fallback: {url}", flush=True)
        except Exception as e:
            print(f"[hunter] AI extraction failed, using fallback for {url}: {e}", flush=True)

    return fallback_extract(url, page_title, heading, text)


def write_raw_jobs(path: str, jobs: list):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp_path = path + ".tmp"
    with open(tmp_path, "w", encoding="utf-8") as f:
        json.dump(jobs, f, ensure_ascii=False, indent=2)
    os.replace(tmp_path, path)


def main():
    plan_path = os.path.join(WORKSPACE, "search_plan.json")
    if not os.path.exists(plan_path):
        print("未找到 search_plan.json，无法执行官网 Hunter。", flush=True)
        raise SystemExit(2)
    try:
        with open(plan_path, "r", encoding="utf-8-sig") as f:
            plan = json.load(f)
    except Exception as e:
        print(f"search_plan.json 读取失败：{e}", flush=True)
        raise SystemExit(2)

    queries = plan.get("search_keywords_deepseek") or []
    if not isinstance(queries, list) or not queries:
        print("search_plan.json 中没有可用的 search_keywords_deepseek。", flush=True)
        raise SystemExit(2)

    all_jobs = []
    seen_urls = set()
    fetched_pages = 0
    for kw in queries[:8]:
        if fetched_pages >= MAX_PAGES:
            break
        print(f"正在搜索: {kw}", flush=True)
        for item in search_with_deepseek(str(kw)):
            if fetched_pages >= MAX_PAGES:
                break
            url = str(item.get("url") or item.get("link") or "").strip()
            if not re.match(r"^https?://", url, re.I) or url in seen_urls:
                continue
            seen_urls.add(url)
            fetched_pages += 1
            print(f"  抓取详情({fetched_pages}/{MAX_PAGES}): {url}", flush=True)
            job = extract_job_detail(url)
            if job:
                job.setdefault("source", "official_hunter")
                all_jobs.append(job)
        time.sleep(0.2)

    out_path = os.path.join(WORKSPACE, "raw_jobs.json")
    write_raw_jobs(out_path, all_jobs)
    print(f"猎头完成：抓取 {fetched_pages} 个页面，产出 {len(all_jobs)} 个职位。结果已写入 {out_path}", flush=True)


if __name__ == "__main__":
    main()
