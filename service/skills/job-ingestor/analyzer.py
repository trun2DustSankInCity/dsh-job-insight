# -*- coding: utf-8 -*-
"""
职位文本分析器（job-ingestor 共享模块）
从职位标题 / 公司 / 地点 / 描述中抽取并归一化：工作城市、经验要求、学历要求、薪资。
设计原则：
- 只抽取文本中明确出现的信息，宁可留空也不猜测
- 先规则抽取（高精度、确定性），本地 LLM 用于补漏与复核
"""
import re
import json
import hashlib

CITY_NAMES = [
    "北京","上海","广州","深圳","杭州","成都","南京","武汉","西安","苏州","天津","重庆","长沙","郑州","青岛","济南","合肥",
    "福州","厦门","南昌","昆明","贵阳","南宁","海口","三亚","太原","石家庄","沈阳","大连","长春","哈尔滨","呼和浩特",
    "兰州","西宁","银川","乌鲁木齐","拉萨","珠海","佛山","东莞","中山","惠州","江门","肇庆","汕头","湛江","茂名","韶关",
    "清远","梅州","潮州","揭阳","汕尾","河源","阳江","云浮","香港","澳门","台北","高雄","无锡","常州","徐州","南通",
    "连云港","淮安","盐城","扬州","镇江","泰州","宿迁","宁波","温州","嘉兴","湖州","绍兴","金华","衢州","舟山","台州",
    "丽水","泉州","漳州","莆田","三明","龙岩","南平","宁德","烟台","潍坊","临沂","济宁","淄博","枣庄","东营","威海",
    "日照","泰安","德州","聊城","滨州","菏泽","洛阳","开封","新乡","安阳","许昌","平顶山","南阳","焦作","商丘","周口",
    "驻马店","信阳","绵阳","德阳","宜宾","泸州","南充","乐山","达州","自贡","遵义","曲靖","大理","桂林","柳州","北海",
    "宜昌","襄阳","荆州","十堰","黄石","孝感","株洲","湘潭","衡阳","岳阳","常德","郴州","芜湖","蚌埠","安庆","阜阳",
    "滁州","马鞍山","九江","赣州","上饶","宜春","吉林","鞍山","抚顺","锦州","营口","大庆","齐齐哈尔","牡丹江","包头",
    "鄂尔多斯","榆林","宝鸡","咸阳","天水","唐山","保定","廊坊","邯郸","秦皇岛","沧州","张家口","承德","邢台","衡水",
]
CITY_SET = set(CITY_NAMES)
CITY_RE = "(?:" + "|".join(sorted(CITY_NAMES, key=len, reverse=True)) + ")"
CITY_GROUP_SRC = CITY_RE + "(?:[\\s、/,，·/|｜]*" + CITY_RE + ")*"

SHORTHAND = {
    "北上广深": ["北京","上海","广州","深圳"],
    "北上杭深": ["北京","上海","杭州","深圳"],
    "北上深": ["北京","上海","深圳"],
    "北上广": ["北京","上海","广州"],
    "广深": ["广州","深圳"],
    "京津": ["北京","天津"],
    "沪杭": ["上海","杭州"],
}
SHORTHAND_CHARS = {"北": "北京", "上": "上海", "广": "广州", "深": "深圳", "杭": "杭州"}

STOP_CITY_WORDS = ["城市热线", "城市大脑", "城市更新"]


def _dedupe(seq):
    seen = set()
    out = []
    for x in seq:
        if x and x not in seen:
            seen.add(x)
            out.append(x)
    return out


def job_content_hash(job):
    """Hash the fields that affect search/vector content, not crawl metadata."""
    parts = [str(job.get(k) or "") for k in ("title", "company", "location", "description")]
    return hashlib.sha1("\x1f".join(parts).encode("utf-8")).hexdigest()


def find_cities(text):
    if not text:
        return []
    return _dedupe(re.findall(CITY_RE, text))


def parse_city_token(token, strict=True):
    """解析一个城市列表 token，如 '北京/上海/深圳' 或 '北上杭深'。
    strict=True 时要求去掉城市名与分隔符后基本无其他内容，避免把公司名/句子中的城市误当工作城市。"""
    if not token:
        return []
    t = token.strip().strip("（）()【】[]")
    cities = find_cities(t)
    if cities:
        leftover = re.sub(CITY_RE, "", t)
        leftover = re.sub(r"[\\s、/,，·/|｜\\-–—－_及和等]", "", leftover)
        if not strict:
            return cities
        if leftover == "" or leftover in ("招聘", "工作", "城市", "地区", "岗位"):
            return cities
        if re.fullmatch(r"(?:招聘|工作|城市|地区|岗位|校区|分部){0,2}", leftover):
            return cities
        return []
    tt = re.sub(r"[\\s、/,，·/|｜]", "", t)
    if len(tt) >= 2 and all(ch in SHORTHAND_CHARS for ch in tt):
        return _dedupe(SHORTHAND_CHARS[ch] for ch in tt)
    return []


def clean_location_raw(location):
    """从采集器的 location 字段解析城市（可能带 '深圳·南山区' / '北京市,上海市'）"""
    return find_cities(location or "")


# ---------------- 城市抽取 ----------------

_DESC_LOC_PATTERNS = [
    re.compile(r"(?:工作地点|工作城市|上班地点|工作地址|办公地点|办公地址|招聘城市|工作地|所在地|所属城市|地点|城市|坐标|base地点|base|Base|BASE)\s*[:：]?\s*([^\n，,。；;|｜]{1,50})"),
    re.compile(r"[·•|｜]\s*(" + CITY_GROUP_SRC + r")\s*[·•|｜]"),
    re.compile(r"(" + CITY_GROUP_SRC + r")\s*(?:全职|正式)"),
    re.compile(r"(?:全职|正式)\s*(" + CITY_GROUP_SRC + r")"),
]

_TITLE_PATTERNS = [
    re.compile(r"[（(【\[]\s*([^（()）【】\[\]]{1,40})\s*[）)】\]]"),
    re.compile(r"(?:" + CITY_GROUP_SRC + r")\s*招聘"),
]


def extract_cities_from_description(desc):
    if not desc:
        return []
    found = []
    for pat in _DESC_LOC_PATTERNS:
        for m in pat.finditer(desc):
            group = m.group(1) or ""
            cs = find_cities(group)
            if cs:
                found.extend(cs)
        if found:
            break
    return _dedupe(found)


def extract_cities_from_title(title):
    if not title:
        return []
    found = []
    # 1) 括号内容：纯城市列表 / 以城市开头（如「上海徐汇区 ...」「【北京 ...】」）/ 含多城市列表
    for m in re.finditer(r"[（(【\[「]([^（()）【】\[\]「」]{1,50})[）)】\]」]", title):
        seg = m.group(1).strip()
        cs = parse_city_token(seg)
        if cs:
            found.extend(cs)
            continue
        lead = re.match(r"^(" + CITY_RE + r")(?:\s|区|市|·|/|、|，|,|$)", seg)
        if lead:
            found.append(lead.group(1))
            continue
        grp = re.search(CITY_RE + r"(?:\s*[、/,，]\s*" + CITY_RE + r")+", seg)
        if grp:
            found.extend(find_cities(grp.group(0)))
    # 2) 标题中显式的多城市列表，如 "东莞/上海/北京"、"北京、杭州"
    for m in re.finditer(CITY_RE + r"(?:\s*[、/,，·]\s*" + CITY_RE + r")+", title):
        found.extend(find_cities(m.group(0)))
    # 3) "北京招聘" 形式
    for m in re.finditer(r"(?:" + CITY_GROUP_SRC + r")\s*招聘", title):
        found.extend(find_cities(m.group(0)))
    # 4) 标题分段（- _ | 等）里纯粹的城市列表 token，如 "-北京/上海/深圳"、"-北上杭深"
    parts = re.split(r"[-–—－_|｜ ]", title)
    for part in parts:
        cs = parse_city_token(part)
        if cs:
            found.extend(cs)
    # 5) 缩写，如 北上杭深
    for m in re.finditer(r"(?:^|[-–—－_\s（(])([北上广深杭]{2,4})(?:$|[-–—－_\s）)])", title):
        found.extend(parse_city_token(m.group(1)))
    return _dedupe(found)


def extract_city_rule(title, location, description, company):
    desc_cities = extract_cities_from_description(description)
    if desc_cities:
        return desc_cities, "desc"
    title_cities = extract_cities_from_title(title)
    if title_cities:
        return title_cities, "title"
    if (company or "").strip():
        loc_cities = clean_location_raw(location)
        if loc_cities:
            return loc_cities, "location_official"
    return [], ""


# ---------------- 经验要求 ----------------

_EXP_TOKEN = r"(不限|应届|在校/应届|无经验|经验不限|实习|\d+\s*[-~—至]\s*\d+\s*年|\d+\s*年(?:及)?以上|\d+\s*年以内|\d+\s*年以下|\d+\s*年|\d+\s*个月)"

_EXP_PATTERNS = [
    re.compile(r"(?:工作经验|经验要求|经验|工作年限)\s*[:：]?\s*(" + _EXP_TOKEN + r")"),
    re.compile(r"(\d+\s*[-~—至]\s*\d+\s*年)(?:相关)?经验"),
    re.compile(r"(\d+\s*年(?:及)?以上)(?:相关)?经验"),
    re.compile(r"(\d+\s*年以内)(?:相关)?经验"),
    re.compile(r"经验不限|不限经验"),
    re.compile(r"(在校/应届|应届生|应届毕业生|应届)"),
    re.compile(r"(实习)"),
    re.compile(r"(\d+\s*[-~—至]\s*\d+\s*年)"),
    re.compile(r"(\d+\s*年(?:及)?以上)"),
    re.compile(r"(\d+\s*年以内)"),
]


def normalize_experience(raw):
    if not raw:
        return ""
    s = re.sub(r"\s+", "", str(raw))
    s = s.replace("至", "-").replace("—", "-").replace("~", "-").replace("–", "-")
    if "不限" in s:
        return "不限"
    if "在校" in s or "应届" in s:
        return "应届"
    if "实习" in s:
        return "实习"
    if "无经验" in s:
        return "不限"
    if "项目经验优先" in s:
        return "经验优先"
    m = re.search(r"(\d+)-(\d+)年", s)
    if m:
        a, b = int(m.group(1)), int(m.group(2))
        if a >= 1900 or b > 40:
            return ""
        return f"{a}-{b}年"
    m = re.search(r"(\d+)年以内", s)
    if m:
        n = int(m.group(1))
        return "1年以内" if n <= 1 else f"{n}年以内"
    m = re.search(r"(\d+)年以下", s)
    if m:
        return f"{int(m.group(1))}年以内"
    m = re.search(r"(\d+)个月", s)
    if m:
        return "1年以内"
    m = re.search(r"(\d+)年", s)
    if m:
        n = int(m.group(1))
        if n > 40 or n >= 1900:
            return ""
        return f"{n}年以上"
    return ""


def extract_experience_rule(description, title=""):
    text = description or ""
    for pat in _EXP_PATTERNS:
        m = pat.search(text)
        if m:
            raw = m.group(1) if pat.groups else m.group(0)
            val = normalize_experience(raw)
            if val:
                return val
    # 标题里的 "3年以上" / "1-3年" 等（较少见）
    m = re.search(r"(\d+\s*[-~—至]\s*\d+\s*年|\d+\s*年以上)", title or "")
    if m:
        return normalize_experience(m.group(1))
    return ""


# ---------------- 学历要求 ----------------

_EDU_WORD = r"(大专|专科|本科|硕士|研究生|博士|博士后|不限|高中|中专|MBA)"
_EDU_PATTERNS = [
    re.compile(r"学历(?:要求)?\s*[:：]?\s*(" + _EDU_WORD + r")(及以上|以上)?"),
    re.compile(r"(" + _EDU_WORD + r")(及以上|以上)?\s*学历"),
    re.compile(r"(要求|任职资格|任职要求|岗位要求|基本要求)[^。\n]{0,30}?(" + _EDU_WORD + r")(及以上|以上)?"),
    re.compile(r"(" + _EDU_WORD + r")(及以上|以上)?"),
]


def normalize_education(raw):
    if not raw:
        return ""
    s = re.sub(r"\s+", "", str(raw))
    if "不限" in s:
        return "不限"
    m = re.search(r"(博士后|博士|硕士|研究生|本科|大专|专科|高中|中专|MBA)", s)
    if not m:
        return ""
    word = m.group(1)
    mapping = {"专科": "大专", "研究生": "硕士", "MBA": "硕士"}
    word = mapping.get(word, word)
    if word == "博士后":
        word = "博士"
    if "以上" in s:
        # 仅保留紧邻的 "以上/及以上"
        return f"{word}及以上"
    return word


def extract_education_rule(description, title=""):
    text = description or ""
    for idx, pat in enumerate(_EDU_PATTERNS):
        for m in pat.finditer(text):
            if idx == 3:
                # 最后兜底：仅在要求/学历上下文中使用
                ctx = text[max(0, m.start() - 12): m.end() + 8]
                if not re.search(r"学历|要求|资格|毕业|学位|及以上|以上", ctx):
                    continue
            raw = m.group(0)
            val = normalize_education(raw)
            if val:
                return val
    return ""


# ---------------- 薪资 ----------------

_SALARY_RANGE_RE = re.compile(
    r"(\d+(?:\.\d+)?)\s*[-~—–至]\s*(\d+(?:\.\d+)?)\s*(k|K|w|W|万|千|元(?:/月)?)\s*(?:(?:[·×xX*]\s*|/\s*)(\d{1,2})\s*薪)?(?:\s*/\s*年)?"
)


def _fmt_num(x):
    x = float(x)
    return str(int(x)) if x == int(x) else ("%g" % x)


def normalize_salary(raw):
    if not raw:
        return ""
    s = re.sub(r"\s+", " ", str(raw)).strip()
    s = s.replace("—", "-").replace("–", "-").replace("~", "-").replace("至", "-")
    if "面议" in s:
        return "面议"
    # 区间 + 单位 (+ 薪数)
    m = _SALARY_RANGE_RE.search(s)
    if m:
        lo, hi, unit, months = m.groups()
        unit_n = unit.upper() if unit.lower() in ("k", "w") else unit
        if unit_n == "W":
            unit_n = "万"
        if unit_n == "千":
            unit_n = "K"
        out = f"{_fmt_num(lo)}-{_fmt_num(hi)}{unit_n}"
        if months:
            out += f"·{int(months)}薪"
        return out
    # 年薪/月薪 + 数字（单值或区间）
    m = re.search(r"(年薪|月薪|薪资|薪酬|待遇|工资)\s*[:：]?\s*([^\n,，;；。|]{1,28})", s)
    if m:
        cand = m.group(2).strip()
        cand = re.sub(r"\s*\*\s*", "·", cand)
        cand = re.sub(r"\s*[xX×]\s*", "×", cand)
        cand = re.sub(r"\s+", "", cand)
        if re.search(r"\d", cand) or "面议" in cand or re.search(r"参照|标准|补贴|住房", cand):
            if "面议" in cand:
                return "面议"
            return cand[:30]
    if "面议" in s:
        return "面议"
    m = re.search(r"(\d+(?:\.\d+)?\s*万\s*(?:[/-]\s*\d+(?:\.\d+)?\s*万)?(?:\s*/\s*年)?)", s)
    if m:
        return re.sub(r"\s+", "", m.group(1))
    return ""


def extract_salary_rule(description, title=""):
    text = description or ""
    # 1) 明确的薪资字段
    for pat in [
        re.compile(r"(?:薪资|薪酬|工资|月薪|年薪|待遇|薪水)\s*[:：]?\s*([^\n,，;；。|]{1,30})"),
    ]:
        for m in pat.finditer(text):
            cand = m.group(1)
            val = normalize_salary(cand)
            if val and (re.search(r"\d", val) or val == "面议" or re.search(r"参照|标准|补贴|住房", val)):
                return val
    # 2) 全文中的薪资区间
    m = _SALARY_RANGE_RE.search(text)
    if m:
        return normalize_salary(m.group(0))
    # 3) 万/年薪
    m = re.search(r"(\d+(?:\.\d+)?\s*[-~—–至]\s*\d+(?:\.\d+)?\s*万(?:\s*/\s*年)?)", text)
    if m:
        return normalize_salary(m.group(1))
    # 4) 面议
    if re.search(r"薪资面议|薪酬面议|待遇面议|面议", text):
        return "面议"
    # 5) 原有非数字描述
    if re.search(r"参照[^\n。]{1,15}标准|提供[^\n。]{0,10}(住房|补贴)|事业单位标准", text):
        m = re.search(r"(参照[^\n。]{1,20}标准[^\n。]{0,20}|[^\n。]{0,10}提供[^\n。]{0,15}(?:住房|补贴)[^\n。]{0,10})", text)
        if m:
            return m.group(1).strip()[:40]
    return ""


# ---------------- 汇总 ----------------

def infer_job_type(title, description):
    """区分正式工作 / 实习工作（默认正式）"""
    t = (title or "").strip()
    d = (description or "").strip()
    if re.search(r"实习生|實習生|见习|見習|实习|實習|\bintern(?:ship)?\b", t, re.I):
        return "实习"
    if re.search(r"\bintern(?:ship)?\b", d, re.I):
        return "实习"
    if re.search(r"实习生|實習生|实习岗位|實習崗位|实习机会|實習機會|实习招聘|實習招聘|日常实习|日常實習|暑期实习|暑期實習|寒假实习|寒假實習|实习期|實習期|招聘实习|社招实习|可转正|可轉正|提供转正|提供轉正", d):
        return "实习"
    return "正式"


def analyze_rule_based(job):
    title = (job.get("title") or "").strip()
    company_raw = (job.get("company") or "").strip()
    location_raw = (job.get("location_raw") if job.get("location_raw") is not None else job.get("location") or "").strip()
    description = (job.get("description") or "").strip()
    cities, city_source = extract_city_rule(title, location_raw, description, company_raw)
    company, company_source, company_ambiguous = extract_company_rule(title, description)
    return {
        "cities": cities,
        "city": cities[0] if cities else "",
        "city_source": city_source,
        "experience": extract_experience_rule(description, title),
        "education": extract_education_rule(description, title),
        "salary": extract_salary_rule(description, title),
        "company": company,
        "company_source": company_source,
        "company_ambiguous": company_ambiguous,
        "job_type": infer_job_type(title, description),
    }



# ---------------- 公司名称 ----------------

COMPANY_ALIASES = {
    "腾讯云": "腾讯", "腾讯": "腾讯", "TEG": "腾讯",
    "Baidu": "百度", "Meituan": "美团", "rednote": "小红书", "Xiaohongshu": "小红书",
    "火山引擎": "字节跳动", "文心一言": "百度", "ModelBest": "面壁智能",
    "中移信息技术": "中国移动", "国寿财富": "中国人寿", "国寿海外金融科技中心": "中国人寿", "2012实验室": "华为",
    "字节跳动": "字节跳动", "抖音集团": "字节跳动", "字节": "字节跳动", "抖音": "字节跳动",
    "阿里巴巴集团": "阿里巴巴", "阿里巴巴控股集团": "阿里巴巴", "阿里巴巴": "阿里巴巴", "阿里云": "阿里巴巴", "阿里集团": "阿里巴巴", "阿里": "阿里巴巴",
    "淘天集团": "阿里巴巴", "淘天": "阿里巴巴", "钉钉": "阿里巴巴", "饿了么": "阿里巴巴", "支付宝": "阿里巴巴", "菜鸟": "阿里巴巴", "飞猪": "阿里巴巴", "高德": "阿里巴巴", "阿里国际": "阿里巴巴",
    "蚂蚁集团": "蚂蚁集团", "蚂蚁": "蚂蚁集团",
    "百度智能云": "百度", "百度": "百度",
    "美团": "美团", "小红书": "小红书",
    "京东科技集团": "京东", "京东集团": "京东", "京东世纪贸易": "京东", "京东": "京东",
    "拼多多集团": "拼多多", "拼多多": "拼多多",
    "华为技术有限公司": "华为", "华为投资控股有限公司": "华为", "华为HUAWEI": "华为", "华为": "华为",
    "北京快手科技有限公司": "快手", "快手科技": "快手", "快手": "快手", "可灵AI": "快手",
    "网易游戏": "网易", "网易": "网易",
    "哔哩哔哩": "哔哩哔哩", "B站": "哔哩哔哩",
    "科大讯飞": "科大讯飞", "智谱华章": "智谱", "智谱": "智谱", "月之暗面": "月之暗面", "商汤": "商汤", "旷视": "旷视", "第四范式": "第四范式",
    "小米": "小米", "中兴通讯": "中兴通讯", "比亚迪": "比亚迪", "宁德时代": "宁德时代", "携程": "携程", "滴滴": "滴滴", "贝壳": "贝壳", "得物": "得物",
    "微软": "微软", "亚马逊": "亚马逊", "IBM": "IBM", "特斯拉": "特斯拉", "蔚来": "蔚来", "小鹏汽车": "小鹏汽车", "理想汽车": "理想汽车", "吉利": "吉利", "长城汽车": "长城汽车", "奇瑞": "奇瑞",
    "上汽集团": "上汽集团", "广汽集团": "广汽集团", "中国一汽": "中国一汽", "长安汽车": "长安汽车",
    "浪潮": "浪潮", "用友": "用友", "金蝶": "金蝶", "东软": "东软", "软通动力": "软通动力", "中软国际": "中软国际", "德勤": "德勤", "普华永道": "普华永道", "安永": "安永", "毕马威": "毕马威", "埃森哲": "埃森哲",
    "华润置地有限公司": "华润集团", "华润置地": "华润集团", "华润数科控股有限公司": "华润集团", "华润数科": "华润集团", "华润电力": "华润集团", "华润三九": "华润集团", "华润万家": "华润集团", "华润啤酒": "华润集团", "华润万象生活": "华润集团", "华润集团": "华润集团", "华润": "华润集团",
    "招商银行": "招商银行", "招银网络科技": "招商银行", "招行": "招商银行",
    "平安银行": "平安银行", "平安科技": "平安银行", "中国平安": "中国平安",
    "深圳前海微众银行": "微众银行", "微众银行": "微众银行", "微众": "微众银行",
    "中国工商银行": "工商银行", "工商银行": "工商银行", "工行": "工商银行",
    "中国建设银行": "建设银行", "建设银行": "建设银行",
    "中国农业银行": "农业银行", "农业银行": "农业银行",
    "中国银行": "中国银行", "交通银行": "交通银行", "兴业银行": "兴业银行", "浦发银行": "浦发银行", "民生银行": "民生银行", "广发银行": "广发银行", "中信银行": "中信银行", "光大银行": "光大银行", "华夏银行": "华夏银行", "邮储银行": "邮储银行",
    "中国人寿财产保险股份有限公司": "中国人寿", "中国人寿": "中国人寿",
    "中国人民财产保险股份有限公司": "中国人民财产保险", "中国人民保险集团": "中国人民财产保险", "中国人民财产保险": "中国人民财产保险", "中国人保": "中国人民财产保险", "人保财险": "中国人民财产保险",
    "中国太平洋财产保险股份有限公司": "中国太平洋保险", "中国太平洋人寿保险股份有限公司": "中国太平洋保险", "中国太平洋保险": "中国太平洋保险",
    "建信金融科技有限责任公司": "建信金融科技", "建信金融科技": "建信金融科技", "建信金科": "建信金融科技",
    "招商局集团": "招商局集团", "中金公司": "中金公司", "中金": "中金公司", "中信集团": "中信集团",
    "中国移动通信集团": "中国移动", "中国移动": "中国移动", "中国电信": "中国电信", "中国联通": "中国联通",
    "中国南方电网": "南方电网", "南网数字集团": "南方电网", "数字电网": "南方电网", "南方电网": "南方电网",
    "国家电网": "国家电网", "国家能源集团": "国家能源集团", "国家能源": "国家能源集团", "国家电投": "国家电投",
    "中国华能": "中国华能", "中国大唐": "中国大唐", "中国华电": "中国华电", "中国三峡": "中国三峡", "中核集团": "中核集团", "中广核": "中广核",
    "鹏城国家实验室": "鹏城实验室", "深圳鹏城实验室": "鹏城实验室", "鹏城实验室": "鹏城实验室",
    "深圳市大数据研究院": "深圳市大数据研究院", "深圳市星火电子工程公司": "深圳市星火电子工程公司",
    "上海人工智能创新中心": "上海人工智能创新中心", "临港实验室": "临港实验室", "中科院": "中国科学院", "中国科学院": "中国科学院",
    "南方科技大学": "南方科技大学", "深圳大学": "深圳大学", "中山大学": "中山大学", "香港中文大学": "香港中文大学", "香港科技大学": "香港科技大学",
    "清华大学": "清华大学", "北京大学": "北京大学", "浙江大学": "浙江大学", "上海交通大学": "上海交通大学", "复旦大学": "复旦大学", "南京大学": "南京大学", "武汉大学": "武汉大学",
    "华中科技大学": "华中科技大学", "电子科技大学": "电子科技大学", "西安交通大学": "西安交通大学", "北京航空航天大学": "北京航空航天大学", "哈尔滨工业大学": "哈尔滨工业大学", "中国科学技术大学": "中国科学技术大学", "华南理工大学": "华南理工大学", "暨南大学": "暨南大学",
}
_ALIAS_KEYS = sorted(COMPANY_ALIASES.keys(), key=len, reverse=True)
_COMPANY_BRAND_RE = re.compile("|".join(re.escape(k) for k in _ALIAS_KEYS))
_ORG_SUFFIX_RE = re.compile(
    r"((?:[\u4e00-\u9fa5A-Za-z0-9]{2,24}?)(?:股份有限公司|有限责任公司|有限公司|集团|银行|实验室|研究院|设计院|研究所|大学|学院|医院|电网))"
)
_ORG_STOPWORDS = ["哪些", "多家", "各家", "国有", "各大", "从各", "如何", "成为", "今年", "子公司", "为你推荐", "AI人才", "推荐", "招聘", "公司规模", "科技子公司", "家中国公司", "研究院所"]


def canonical_company(name):
    """把公司名归一为品牌简称；无法识别时返回清理后的机构全称"""
    if not name:
        return ""
    s = str(name).strip().strip("【】[]「」『』（）()《》“”‘’_-—–|｜· ")
    s = s.replace('"', "").replace("'", "").strip()
    s = re.sub(r"^(?:19|20)\d{2}年?", "", s)
    s = re.sub(r"^\d+\.", "", s)
    s = re.sub(r"\d{4}年?", "", s).strip()
    if not s:
        return ""
    if s in COMPANY_ALIASES:
        return COMPANY_ALIASES[s]
    hit = None
    for k in _ALIAS_KEYS:
        if k in s:
            hit = COMPANY_ALIASES[k]
            break
    if hit:
        return hit
    if any(w in s for w in _ORG_STOPWORDS):
        return ""
    m = _ORG_SUFFIX_RE.search(s)
    if m:
        cand = m.group(1).strip()
        cand = re.sub(r"^(?:19|20)\d{2}年?", "", cand)
        cand = re.sub(r"^\d+\.", "", cand)
        bad = ("集团有限公司", "股份有限公司", "有限公司", "有限责任公司", "科技有限公司", "网络科技有限公司", "信息科技有限公司", "数字科技有限公司")
        if len(cand) >= 4 and cand not in bad and not any(w in cand for w in _ORG_STOPWORDS):
            return cand[:30]
    return ""


def find_brands(text):
    if not text:
        return []
    return _dedupe(COMPANY_ALIASES[m.group(0)] for m in _COMPANY_BRAND_RE.finditer(text))


def extract_company_rule(title, description):
    """从标题/描述抽取招聘公司。返回 (company, source, ambiguous)"""
    title = title or ""
    desc = description or ""
    # 1) 标题中直接出现的已知品牌
    tb = find_brands(title)
    if len(tb) == 1:
        return tb[0], "title_brand", False
    if len(tb) > 1:
        return "", "", True

    # 2) 标题中的明确模式：_X招聘 / -X招聘 / X招聘信息
    for m in re.finditer(r"[_\-|｜]\s*([^_\-|｜\s]{2,26}?)\s*招聘(?:信息|启事|官网)?", title):
        raw = m.group(1)
        c = canonical_company(raw)
        if c:
            return c, "title_pattern", False
    # 标题中 "X招聘" 且 X 本身是已知品牌/机构
    for m in re.finditer(r"([\u4e00-\u9fa5A-Za-z0-9]{2,26}?)\s*招聘(?:信息|启事|官网)?", title):
        raw = m.group(1)
        if raw in COMPANY_ALIASES:
            return COMPANY_ALIASES[raw], "title_pattern", False

    # 3) 标题中的机构全称（带 有限公司/集团/实验室/银行 等后缀）
    for m in _ORG_SUFFIX_RE.finditer(title):
        raw = m.group(1)
        c = canonical_company(raw)
        if c:
            return c, "title_org", False

    # 4) 描述中的明确模式
    for pat in [
        re.compile(r"【([^【】]{2,30}?)】\s*诚聘"),
        re.compile(r"(?:招聘单位|所属公司|所属机构|公司名称|用人单位)\s*[:：]\s*([^\n，,。；;|]{2,30})"),
        re.compile(r"([\u4e00-\u9fa5A-Za-z0-9]{2,24}?)\s*公司规模"),
    ]:
        for m in pat.finditer(desc[:500]):
            c = canonical_company(m.group(1))
            if c:
                return c, "desc_pattern", False

    # 5) 描述中只出现单一已知品牌
    db = find_brands(desc)
    if len(db) == 1:
        return db[0], "desc_brand", False
    return "", "", len(db) > 1
