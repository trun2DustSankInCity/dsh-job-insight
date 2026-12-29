"""deepseek-web-search：联网搜索（抓取搜索结果页返回 JSON），不内置、不依赖任何 API Key。"""

import base64
import gzip
import json
import os
import re
import sys
import urllib.parse
import urllib.request
from html import unescape

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
      "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36")

# 完整浏览器请求头。缺少 Accept / Accept-Language 时，百度会返回反爬拦截页（约 1.4KB）。
HEADERS = {
    "User-Agent": UA,
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
    "Accept-Encoding": "gzip",
}


def _fetch(url, timeout=15):
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        data = resp.read()
    if data[:2] == b"\x1f\x8b":
        data = gzip.decompress(data)
    return data.decode("utf-8", errors="ignore")


def _strip(s):
    # 块级标签转空格；其余内联标签（如百度/Bing 的高亮 <em>）直接删除，
    # 避免在 CJK 词中间插入空格。
    s = re.sub(r"<(?:br|/p|/div|/li|/h[1-6]|/tr|/td|/section|/article)\s*/?>",
               " ", s, flags=re.IGNORECASE)
    s = re.sub(r"<[^>]+>", "", s)
    s = unescape(s)
    return re.sub(r"\s+", " ", s).strip()


def _unwrap_bing(href):
    """Bing 结果链接可能是 /ck/a 重定向，提取真实 URL。"""
    if "ck/a" in href:
        m = re.search(r"[?&]u=a1([^&]+)", href)
        if m:
            try:
                return base64.urlsafe_b64decode(m.group(1) + "===").decode("utf-8", "ignore")
            except Exception:
                pass
    return href


def search_bing(query, count=10):
    url = ("https://www.bing.com/search?q=" + urllib.parse.quote(query)
           + f"&count={count}&mkt=zh-CN&setlang=zh-hans")
    html = _fetch(url)
    results = []
    for block in re.findall(r'<li class="b_algo".*?</li>', html, re.DOTALL):
        m = re.search(r'<h2[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>(.*?)</a>', block, re.DOTALL)
        if not m:
            continue
        real = _unwrap_bing(m.group(1))
        title = _strip(m.group(2))
        sm = re.search(r'<p[^>]*>(.*?)</p>', block, re.DOTALL)
        snippet = _strip(sm.group(1)) if sm else ""
        if title and real.startswith("http"):
            results.append({"title": title, "url": real, "snippet": snippet})
    return results


def search_360(query, count=10):
    """360 搜索（so.com）。中文多词查询命中最好、且未被反爬拦截的通道。

    结果块的 data-mdurl="..." 属性即为真实目标 URL（so.com/link 重定向
    只会跳到 hao.360.com，不可用于解析真实地址）。
    """
    url = "https://www.so.com/s?q=" + urllib.parse.quote(query)
    html = _fetch(url)
    results = []
    for block in re.split(r'(?=<li class="res-list)', html)[1:]:
        if not block.startswith('<li class="res-list'):
            continue
        h3 = re.search(r'<h3[^>]*>\s*<a[^>]*>(.*?)</a>', block, re.DOTALL)
        mu = re.search(r'data-mdurl="([^"]+)"', block)
        if not h3 or not mu:
            continue
        title = _strip(h3.group(1))
        real = unescape(mu.group(1))
        # 跳过 360 侧栏/onebox 结果（短视频、图片、排行），它们不是真实网页
        if re.search(r"//(?:tv\.360kan\.com|ranks\.hao\.360\.com|image\.so\.com)/", real):
            continue
        sm = re.search(r'class="[^"]*res-desc[^"]*"[^>]*>(.*?)</p>', block, re.DOTALL)
        snippet = _strip(sm.group(1)) if sm else ""
        if title and real.startswith("http"):
            results.append({"title": title, "url": real, "snippet": snippet})
        if len(results) >= count:
            break
    return results


def search_baidu(query, count=10):
    """百度搜索。中文查询的次通道（频繁请求会触发「安全验证」反爬）。

    结果块的 mu="..." 属性即为真实目标 URL（无需再解析 /link 重定向，
    该重定向在本机网络会返回 HTTP 412）。
    """
    url = ("https://www.baidu.com/s?wd=" + urllib.parse.quote(query)
           + f"&ie=utf-8&rn={count}")
    html = _fetch(url)
    results = []
    for block in re.split(r'(?=<div class="result c-container)', html)[1:]:
        h3 = re.search(r'<h3[^>]*>\s*<a[^>]*>(.*?)</a>', block, re.DOTALL)
        if not h3:
            continue
        title = _strip(h3.group(1))
        mu = re.search(r'\bmu="([^"]+)"', block)
        real = unescape(mu.group(1)) if mu else ""
        if not real.startswith("http"):
            a = re.search(r'<h3[^>]*>\s*<a[^>]*href="([^"]+)"', block)
            real = a.group(1) if a else ""
        sm = re.search(r'class="[^"]*summary-text[^"]*"[^>]*>(.*?)</(?:span|div)>',
                       block, re.DOTALL)
        snippet = _strip(sm.group(1)) if sm else ""
        if title and real.startswith("http"):
            results.append({"title": title, "url": real, "snippet": snippet})
        if len(results) >= count:
            break
    return results


def search_duckduckgo(query, count=10):
    url = "https://html.duckduckgo.com/html/?q=" + urllib.parse.quote(query)
    html = _fetch(url, timeout=8)
    results = []
    items = re.findall(r'class="result__a"[^>]*href="([^"]+)"[^>]*>(.*?)</a>', html, re.DOTALL)
    snips = re.findall(r'class="result__snippet"[^>]*>(.*?)</a>', html, re.DOTALL)
    for i, (href, title) in enumerate(items[:count]):
        m = re.search(r'uddg=([^&]+)', href)
        real = urllib.parse.unquote(m.group(1)) if m else href
        title = _strip(title)
        snippet = _strip(snips[i]) if i < len(snips) else ""
        if title and real.startswith("http"):
            results.append({"title": title, "url": real, "snippet": snippet})
    return results


def _relevant(results, query):
    """轻量相关性校验：多词查询时，结果里应出现「首个词之外」的查询词。

    用于识别 Bing 对多词 CJK 查询「塌缩成首个词」的坏结果，从而回退到下一通道。
    """
    terms = [t for t in re.split(r"\s+", query.strip()) if len(t) >= 2]
    if len(terms) <= 1:
        return bool(results)
    hay = " ".join((r.get("title", "") + " " + r.get("snippet", "")) for r in results)
    return any(t in hay for t in terms[1:])


def _search(query, count=10):
    """联网搜索，返回 [{title, url, snippet}]。

    通道顺序：中文查询 -> 360 -> 百度 -> Bing；其余 -> Bing。
    DuckDuckGo 始终作为最后兜底（本机网络常不可达，故用短超时快速失败）。
    """
    is_cjk = bool(re.search(r"[\u3400-\u9fff]", query))
    chain = ([("360", search_360), ("baidu", search_baidu), ("bing", search_bing)]
             if is_cjk else [("bing", search_bing)])
    chain.append(("duckduckgo", search_duckduckgo))
    fallback = []
    for name, fn in chain:
        try:
            results = fn(query, count)
        except Exception as e:
            print(f"[warn] {name} 搜索失败: {e}", file=sys.stderr)
            continue
        if results and (not is_cjk or _relevant(results, query)):
            return results
        if results and not fallback:
            fallback = results
    return fallback


def search(query: str) -> str:
    """外部函数调用模式入口：返回 JSON 字符串。"""
    return json.dumps(_search(query), ensure_ascii=False)


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print(json.dumps({"error": "请提供搜索关键词"}, ensure_ascii=False))
        sys.exit(1)
    query = " ".join(sys.argv[1:])
    try:
        count = max(1, min(20, int(os.environ.get("JOB_INSIGHT_SEARCH_COUNT") or "10")))
    except Exception:
        count = 10
    results = _search(query, count)
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass
    print(json.dumps(results, ensure_ascii=False, indent=2))


__skill__ = {
    "name": "deepseek-web-search",
    "description": "联网搜索：抓取 Bing/DuckDuckGo 搜索结果，返回真实链接（标题/URL/摘要）。",
    "parameters": {
        "query": {"type": "string", "description": "要搜索的查询词"}
    }
}
